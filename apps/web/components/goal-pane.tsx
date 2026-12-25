"use client";

import * as React from "react";
import Link from "next/link";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, ExternalLink, Pause, Play, Square, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import type { UIMessage } from "ai";

import { MessageResponse } from "@/components/ai-elements/message";
import { authorOf, textOf, type ChatParts } from "@/components/chat-view";
import { GoalCapDialog, GoalCapForm, GoalHandoverDialog, GoalPeopleDialog, GoalPeopleRemoveDialog, GoalShareDialog, GoalStopDialog } from "@/components/goal-dialogs";
import {
  Clauses, Glide, GOAL_NOW, GoalBadge, GoalCredits, GoalLink, GoalRoute, GoalTrack, GoalWatches, goalCapped, goalEnded, goalRests, useGoalWhen, useNow,
} from "@/components/goal-parts";
import { GoalPlanCard } from "@/components/goal-plan-card";
import { Markdown } from "@/components/markdown";
import { PersonAvatar } from "@/components/person-avatar";
import { useCredits } from "@/components/starter-reward";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { OrgGoalChange } from "@/lib/api/real-client";
import { isTeamPlaceholderEmail } from "@/lib/auth/placeholder-email";
import { webBatchCard } from "@/lib/batch-selection";
import { errorCopyKey } from "@/lib/error-copy";
import { clock, dateLabel, dayKey, goalDays, gutter, headline, plain, sinceVisit, weekday, type GoalDay, type GoalMoment } from "@/lib/goal-days";
import { planAnswer } from "@/lib/goal-plan";
import type { GoalDetail } from "@/lib/goals";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { asksEveryone, parseApprovalCardContent, parseChatPromptOptions, parseClickMessage, webReplyPrefix, type ChatPromptOption, type ChatPromptParts, type ResolvedMessagePrompt } from "@/lib/web-chat";

/** What the page around the conversation knows. The conversation itself lays out inside it (ChatPlace). */
export type GoalPageValue = {
  /** Null while its plan is still being worked out. */
  goal: GoalDetail | null;
  busy: boolean;
  /** Makes the changes one after another until one is refused. Returns the error code, or null once the page shows them all. */
  change: (...inputs: OrgGoalChange[]) => Promise<string | null>;
  /** Reads the goal again, or looks whether the conversation has started one. */
  refresh: () => Promise<unknown>;
  /** When the member was last here, as the page opened. */
  visit: string | null;
  /** On the empty list, where the question stands without the page's own header. */
  inline?: boolean;
  /** Drops the talk about a goal that has not started. */
  startOver?: () => void;
  /** Hears what the member sends, before it is sent. */
  sendingRef: React.RefObject<((kind: "message" | "answer") => void) | null>;
};
export const GoalPageContext = React.createContext<GoalPageValue | null>(null);

/** What the person sees largest: the question that is open, why the goal rests, or where it stands. */
type Lead = { key: string; index?: number; text: string };

/** Where the newest line is in view. A question or card taller than the page shows from its first line, except when an answer to it failed: the page says so below it. */
function newest(content: HTMLElement) {
  const end = document.documentElement.scrollHeight - window.innerHeight;
  const open = content.querySelector("[data-failed]") ? null : content.querySelector("[data-open]");
  return open ? Math.min(end, Math.max(0, open.getBoundingClientRect().top + window.scrollY - HEADER)) : end;
}
/** The page's own header with its line of facts, which stays above the conversation. */
const HEADER = 112;

/** Keeps the newest line in view while the person is at it. A goal that ended opens at its top. Only a card that just opened moves the page back up. */
function useNewest(follow: boolean, shown: boolean, content: React.RefObject<HTMLElement | null>) {
  const following = React.useRef(follow);
  const toEnd = React.useCallback(() => {
    following.current = true;
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  }, []);
  React.useEffect(() => {
    const stream = content.current;
    const box = stream?.nextElementSibling as HTMLElement | null | undefined;
    if (!shown || !stream || !box) return;
    // The router scrolls a new page to its top first, so scrolling counts only once the content has its size.
    let ready = false, open = false, sizes = [0, 0];
    const observer = new ResizeObserver(() => {
      const before = sizes, waited = open;
      sizes = [stream.offsetHeight, box.offsetHeight];
      open = !!stream.querySelector("[data-open]");
      const end = document.documentElement.scrollHeight - window.innerHeight;
      const wasAtEnd = window.scrollY > end - (sizes[0] - before[0]) - (sizes[1] - before[1]) - 2;
      // The message box grows with what the person writes. It pushes the end up instead of covering it, and moves nobody who reads above.
      const writing = ready && sizes[1] > before[1] && sizes[0] <= before[0];
      if (writing ? wasAtEnd : follow && following.current) {
        // Whoever reads the open card from its first line stays there, whatever is added below it.
        const top = writing || (open && waited) ? (wasAtEnd ? end : window.scrollY) : newest(stream);
        window.scrollTo({ top, behavior: "instant" });
      }
      ready = true;
    });
    const onScroll = () => {
      if (ready) following.current = window.scrollY > newest(stream) - 80;
    };
    observer.observe(stream);
    observer.observe(box);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, [follow, shown, content]);
  const stay = React.useCallback(() => { following.current = false; }, []);
  return { toEnd, stay };
}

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

const ROW = "relative grid grid-cols-[64px_minmax(0,1fr)] gap-x-5 @max-[640px]/pane:gap-x-3";
/** On a phone what leads takes the whole width, without the time beside it. */
const WIDE = "@max-[640px]/pane:grid-cols-1";
const TIME = "pt-px text-right text-2sm whitespace-nowrap text-muted-foreground tabular-nums";

/** One thing that happened, with its time in the gutter. */
function Row({ id, time, wide = false, open = false, className, children }: { id: string; time?: string; wide?: boolean; open?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <div data-flip={id} data-enter data-open={open || undefined} className={cn(ROW, "py-1.5 text-md", wide && WIDE, className)}>
      <time className={cn(TIME, "leading-6", wide && "@max-[640px]/pane:hidden")}>{time}</time>
      {children}
    </div>
  );
}

/** A past day as one line. It opens to everything that happened then. */
function DayRow({ id, label, day, lines, quiet = false, open, onToggle, children }: {
  id: string; label: string; day?: string; lines: readonly string[]; quiet?: boolean; open: boolean; onToggle?: () => void; children?: React.ReactNode;
}) {
  const text = open && day ? <span className="text-muted-foreground">{day}</span> : (
    <span className={cn("min-w-0 break-words", quiet ? "text-muted-foreground" : "text-foreground")}>
      {lines.map((line, index) => <span key={index} className="line-clamp-2">{line}</span>)}
    </span>
  );
  const time = <time className={cn(TIME, "leading-[22px]", open && "font-medium text-foreground")}>{label}</time>;
  if (!onToggle) return <div data-flip={id} data-enter className={cn(ROW, "py-1.5 text-sm leading-[22px]")}>{time}{text}</div>;
  return (
    <>
      <button
        type="button"
        data-flip={id}
        data-enter
        aria-expanded={open}
        onClick={onToggle}
        className={cn(ROW, "isolate w-full rounded-md py-1.5 pr-8 text-left text-sm leading-[22px] before:absolute before:-inset-x-2 before:inset-y-0 before:-z-1 before:rounded-md before:transition-colors before:duration-150 hover:before:bg-accent active:before:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")}
      >
        {time}
        {text}
        <ChevronDown aria-hidden className={cn("absolute top-2.5 right-2 size-3.5 text-subtle-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      {open ? <>{children}<div className="h-3" /></> : null}
    </>
  );
}

function Dot({ large }: { large: boolean }) {
  return (
    <span aria-hidden className={cn("flex items-center justify-end @max-[640px]/pane:hidden", large ? "h-[34px]" : "h-[26px]")}>
      <span className="size-3 rounded-full bg-(--now) transition-colors duration-200" />
    </span>
  );
}

/** The one thing that leads. Once it is settled it is a line like the others. */
function LeadRow({ id, text, rest, small = false, long = false, was = false, time, recap = false, open = false, children }: {
  id: string; text: string; rest?: React.ReactNode; small?: boolean; long?: boolean; was?: boolean; time?: string; recap?: boolean; open?: boolean; children?: React.ReactNode;
}) {
  const large = !small && !long;
  return (
    <div data-flip={`lead-${id}`} data-enter data-open={open || undefined} className={cn(ROW, was ? "py-1.5" : cn(WIDE, "pb-3", large ? "pt-8" : "pt-6"))}>
      {was ? <time className={cn(TIME, "leading-6")}>{time}</time> : recap ? <span className="@max-[640px]/pane:hidden" /> : <Dot large={large} />}
      <div className="relative min-w-0">
        {time && !was ? <time className={cn(TIME, "absolute right-full mr-10 whitespace-nowrap @max-[640px]/pane:static @max-[640px]/pane:mb-1 @max-[640px]/pane:block @max-[640px]/pane:text-left", large ? "leading-[34px]" : "leading-[26px]")}>{time}</time> : null}
        <h2
          tabIndex={-1}
          data-lead={was ? undefined : ""}
          data-flip={`h-${id}`}
          data-flip-scale=""
          className={cn("break-words outline-hidden", was ? "text-md" : cn("font-semibold text-balance", large ? "text-2.5xl leading-[34px] tracking-[-0.01em]" : "text-lg leading-[26px]"))}
        >
          {was ? text : <Clauses text={text} />}
        </h2>
        {rest ? <div className={cn("break-words text-muted-foreground", was ? "text-sm leading-[22px]" : "mt-2 max-w-[560px] text-md leading-[26px]")}>{rest}</div> : null}
        {children}
      </div>
    </div>
  );
}

const Rest = ({ text }: { text: string }) => text ? <MessageResponse className="[&_p]:my-0">{text}</MessageResponse> : null;

/** What a card or question asks, in one line. */
function promptTitle({ kind, body }: ChatPromptParts, locale: Locale) {
  const batch = webBatchCard(body);
  return batch ? plain(batch.heading) : kind === "choice" ? headline(body, locale).lead : parseApprovalCardContent(body).heading;
}

const LABELLED = /^([^:：\n]{1,24})[:：]\s*(\S.*)$/;

/** What an approval is about: who it goes to and what it is called, then the text itself. */
function CardBody({ lines, className }: { lines: readonly string[]; className?: string }) {
  const first = lines.findIndex((line) => !LABELLED.test(line));
  const labelled = first < 0 ? lines : lines.slice(0, first);
  const body = lines.slice(labelled.length);
  if (!lines.length) return null;
  return (
    <div className={cn("rounded-xl border border-border bg-card break-words text-foreground", className)}>
      {labelled.length ? (
        <dl className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 px-5 py-4 text-sm leading-6 @max-[640px]/pane:px-4", body.length && "border-b border-divider-subtle dark:border-border")}>
          {labelled.map((line, index) => {
            const [, name, value] = LABELLED.exec(line)!;
            return <React.Fragment key={index}><dt className="text-muted-foreground">{name}</dt><dd className="min-w-0">{value}</dd></React.Fragment>;
          })}
        </dl>
      ) : null}
      {body.length ? <div className="space-y-3 px-5 pt-4 pb-5 text-md leading-[26px] @max-[640px]/pane:px-4">{body.map((line, index) => <p key={index}>{line}</p>)}</div> : null}
    </div>
  );
}

function Options({ index, options, onChoose }: { index: number; options: readonly ChatPromptOption[]; onChoose: (option: ChatPromptOption) => void }) {
  const { t } = useLocale();
  return (
    <div role="group" aria-label={t("chatResponseOptions")} className="mt-5 flex flex-wrap gap-2">
      {options.map((option, position) => (
        <Button
          key={option.index}
          variant={position ? "outline" : "default"}
          data-flip={`option-${index}-${option.index}`}
          className="h-auto min-h-9 py-1.5 text-left whitespace-normal @max-[640px]/pane:min-h-10"
          onClick={() => onChoose(option)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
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
          <div className="mt-5 flex flex-wrap items-center gap-2 text-sm">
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
      {value === "org" ? t("goalsSeePeopleToo", { names: shortNames(people, locale) }) : shortNames(people, locale)}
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
              <label className={cn(SEE, "group/see cursor-pointer")}>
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

/** A goal, or the talk about a new one: the conversation in the middle, its plan and credits beside it. */
export function GoalPane({ chat = null }: { chat?: ChatParts | null }) {
  const page = React.useContext(GoalPageContext)!;
  const { goal, busy, change, visit, sendingRef } = page;
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const credits = useCredits();
  const when = useGoalWhen();
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const scrolled = useScrolled();
  const [arrived] = React.useState(() => Date.now());
  /** The member wrote or answered, so the summary of what they missed makes room for the conversation. */
  const [back, setBack] = React.useState(false);
  /** From which message on the talk goes on under the line that led when the member wrote. */
  const [below, setBelow] = React.useState<{ key: string; from: number } | null>(null);
  const [open, setOpen] = React.useState<Record<string, boolean>>({});
  const [unfolded, setUnfolded] = React.useState(false);
  const [dialog, setDialog] = React.useState<"stop" | "cap" | "share" | "people" | "alone" | "remove" | "handover" | "handover-people" | "accept" | null>(null);
  const [facts, setFacts] = React.useState(false);
  const root = React.useRef<HTMLDivElement>(null);
  const stream = React.useRef<HTMLDivElement>(null);
  const moveFocus = React.useRef(false);

  const ended = !!goal && goalEnded(goal);
  const capped = !!goal && goalCapped(goal);
  const web = goal ? goal.app === "web" : true;
  /** Whom everything here waits for, on the page of someone else. */
  const owner = goal && !goal.mine ? goal.owner.name : null;
  const { toEnd, stay } = useNewest(!ended || back, !!(goal || chat?.messages.length), stream);
  const toggle = (key: string) => {
    stay();
    setOpen((current) => ({ ...current, [key]: !current[key] }));
  };

  const messages = chat?.messages ?? [];
  const asksInCheck = (index: number) => messages[index]!.id.startsWith(webReplyPrefix(""));
  /** While the goal is paused or after its end nobody can answer what a check asked. A card the member's own message led to stays open. */
  const rests = (index: number) => !!goal && goalRests(goal) && asksInCheck(index);
  /** Words written while the goal is paused reach Waka as a message with a reply of its own, so "Approve" approved nothing. */
  const passedBy = (index: number) => {
    const next = asksInCheck(index) && messages.find((message, at) => at > index && message.role === "user" && !chat!.aside(at));
    return !!next && messages.some((message) => message.id.startsWith(webReplyPrefix(next.id)));
  };
  const prompts = (chat?.prompts ?? []).map((item, index) => item && {
    ...item, ...(rests(index) && { disabled: true }), ...(passedBy(index) && { selectedLabel: null }),
  });
  /** Whoever cannot answer a card sees it as long as it is open, also while Waka has their own message. */
  const unanswered = (item: ResolvedMessagePrompt | null) => !!owner && !!item && (!item.disabled || !!item.paused);
  /** What waits for the goal to go on. Until then it can be read, and its buttons come back after that. */
  const held = owner ? chat!.prompts.findLastIndex(unanswered)
    : goal?.state === "paused" ? chat?.prompts.findLastIndex((item, index) => item && !item.disabled && rests(index)) ?? -1 : -1;
  /** The card or question a click answered. */
  const clicked = (message: UIMessage) => {
    const click = parseClickMessage(textOf(message));
    const index = click ? prompts.findIndex((item) => item && encodeURIComponent(item.prompt.options[0]?.answer?.interactionId ?? "") === click.interactionId) : -1;
    return click && { label: click.label, index, prompt: prompts[index]?.prompt };
  };
  // The goal can already go on while the reply to their own message still keeps this page from reading the answer.
  const openPrompt = owner ? held >= 0 && !rests(held) && (goal!.state === "waiting" || !chat!.waiting) ? held : -1
    : prompts.findLastIndex((item) => item && !item.disabled && !item.prompt.goal);
  const planning = prompts.findLastIndex((item) => item?.prompt.goal && (!item.disabled || item.paused || (!goal && planAnswer(item)?.approved)));
  const working = !!chat && (chat.waiting || chat.streaming);
  /** Waka answers the member, so where the goal stands comes back after that. A check it runs by itself changes nothing here. */
  const replying = !!chat && (chat.streaming || (chat.waiting && messages.at(-1)?.role === "user"));

  // What leads. One thing at most: an open card or question, then why the goal rests, then how far it is.
  // What a colleague writes who cannot answer it stands below it and changes nothing.
  const last = messages.findLastIndex((_, index) => !chat!.aside(index));
  const lastReply = messages[last]?.role === "assistant" && !prompts[last] ? textOf(messages[last]) : "";
  const asked = goal?.state === "waiting" && openPrompt < 0 ? goal.waitingFor ?? "" : "";
  const inReply = !!asked && plain(lastReply).includes(headline(asked, locale).lead);
  /** Someone the owner chose may answer what a check asks. Anything else waits for the owner, and Waka reads their words after that. */
  const mayAnswer = !owner || (openPrompt >= 0 ? asksEveryone({ id: messages[openPrompt]!.id, text: textOf(messages[openPrompt]!) }) : !!asked && !goal!.approval && (!inReply || asksInCheck(last)));
  const behind = !mayAnswer && (openPrompt >= 0 || goal!.state === "waiting");
  const lead: Lead | null = openPrompt >= 0 ? { key: `prompt-${openPrompt}`, index: openPrompt, text: textOf(messages[openPrompt]!) }
    : !goal || ended ? null
    : asked ? { key: `asked-${asked}`, ...(inReply && { index: last }), text: inReply ? lastReply : asked }
    : capped ? { key: "capped", text: t("goalsCapOut", { cap: credits(goal.credits!.cap) }) }
    : goal.state === "paused" ? { key: "standing", text: goal.progress ?? t("goalsPaused") }
    : goal.progress && (!replying || below?.key === "standing") ? { key: "standing", text: goal.progress } : null;
  const moved = lead && below?.key === lead.key ? below.from : null;
  const anchored = moved ?? (lead?.index !== undefined && last < messages.length - 1 ? last + 1 : null);
  // The question in Waka's last reply leads in its place. Once the member writes, that reply is a line like the others.
  const hidden = lead?.index !== undefined && moved === null ? lead.index : openPrompt;

  const shown = messages.map((message, index) => ({ at: (message.metadata as { at?: string } | undefined)?.at, message: index })).filter(({ message: index }) => {
    if (index === hidden) return false;
    const message = messages[index]!;
    // A card says itself what became of it, so the click on it says nothing new.
    if (message.role === "user") return clicked(message)?.prompt?.kind !== "approval";
    const prompt = prompts[index];
    // Every change writes a new plan. Only the last one counts.
    return !prompt?.prompt.goal || index === planning || !!planAnswer(prompt) || !!parseApprovalCardContent(prompt.prompt.body).intro;
  });
  const written = [...(goal?.log ?? [])].reverse();
  // Finishing writes a short copy of the result, which leads the page.
  if (goal?.result && written.length) written[written.length - 1] = { ...written.at(-1)!, text: t("goalsDone") };
  const away = goal && !ended && !back ? sinceVisit(written, visit, arrived, timeZone) : null;
  const closing = !away || goal!.state !== "active" || openPrompt >= 0 ? lead : null;
  // Progress is also the last thing the goal wrote down, before a handover. Where it leads, it stands once.
  const told = closing?.key === "standing" ? written.findLast(({ text }) => text === goal!.progress) : undefined;
  const log = written.filter((entry) => entry !== told);
  const since = away?.at ?? 0;
  const time = (at?: string) => at ? Date.parse(at) : now;
  const today = dayKey(now, timeZone);
  const days = goalDays(shown.filter(({ at }) => time(at) > since), log.filter(({ at }) => time(at) > since), now, timeZone);
  const before = away ? goalDays(shown.filter(({ at }) => time(at) <= since), log.filter(({ at }) => time(at) <= since), now, timeZone) : [];
  const past = away || ended ? days : days.filter(({ key }) => key !== today);
  const current = away || ended ? [] : days.find(({ key }) => key === today)?.moments ?? [];
  // After the end one can still ask about the goal. That is open like today on a goal under way.
  const asks = ended && (back || shown.some(({ at, message }) => messages[message]!.role === "user" && time(at) > Date.parse(goal.endedAt ?? "")));
  // Past midnight the day the member is reading does not close on them.
  const opens = (day: GoalDay<number>) => !goal || (asks && day.key === today) || (!ended && !away && day.key >= dayKey(arrived, timeZone));
  const isBelow = (moment: GoalMoment<number>) => anchored !== null && moment.message !== undefined && moment.message >= anchored;

  React.useLayoutEffect(() => {
    sendingRef.current = (kind) => {
      if (goal && mayAnswer && (openPrompt >= 0 || asked)) {
        const approval = openPrompt >= 0 ? prompts[openPrompt]!.prompt.kind === "approval" : goal.approval;
        trackProductEvent("waka_goal_answered", { org_id: orgId, kind: approval ? "approval" : "question", method: kind === "answer" ? "button" : "message", by: owner ? "participant" : "owner" });
      }
      setBack(true);
      setBelow(kind === "message" && lead && openPrompt < 0 && !(behind && lead.index !== undefined) ? { key: lead.key, from: below?.key === lead.key ? below.from : messages.length } : null);
      if (kind === "answer") moveFocus.current = true;
      requestAnimationFrame(toEnd);
    };
  });

  // The button someone pressed is gone after it. Go to what leads next, else wait in the conversation.
  const leading = lead && !working ? lead.key : null;
  React.useEffect(() => {
    if (!moveFocus.current) return;
    const at = document.activeElement;
    if (at && at !== document.body && at !== stream.current) {
      moveFocus.current = false;
      return;
    }
    const heading = leading ? root.current?.querySelector<HTMLElement>("[data-lead]") : null;
    (heading ?? stream.current)?.focus({ preventScroll: true });
    if (heading) moveFocus.current = false;
  }, [leading, working, goal?.state, goal?.offer?.name]);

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

  // A turn can change the goal: its plan, its state, or that there is one at all.
  const refresh = React.useEffectEvent(page.refresh);
  const [turn, setTurn] = React.useState({ working, looking: false });
  if (turn.working !== working) setTurn({ working, looking: !working });
  React.useEffect(() => {
    if (turn.looking) void refresh().finally(() => setTurn((current) => current === turn ? { ...turn, looking: false } : current));
  }, [turn]);
  const starting = planning >= 0 && !!planAnswer(prompts[planning]!)?.approved;
  React.useEffect(() => {
    if (!starting || !working) return;
    const timer = window.setInterval(() => refresh(), 1_500);
    return () => window.clearInterval(timer);
  }, [starting, working]);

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
  const decided = (you: TranslationKey, they: TranslationKey, params?: Record<string, string>) => owner ? t(they, { ...params, name: owner }) : t(you, params);
  const see = (audience: Audience) => {
    const chosen = goal!.people?.length;
    if (audience === "org") setDialog("share");
    else if (audience === "people" && !chosen) setDialog("people");
    else if (audience === "personal" && chosen) setDialog("alone");
    else void act({ action: "visibility", visibility: "personal" });
  };
  /** Someone else's words, with the name of who wrote them. */
  const theirs = (index: number | undefined) => index === undefined ? undefined : authorOf(messages[index]!);
  const choose = (index: number) => (option: ChatPromptOption) => chat!.choose(messages[index]!.id, option);

  const moments = (list: readonly GoalMoment<number>[], label?: string) => list.map((item, at) => {
    const before = theirs(list[at - 1]?.message);
    return moment(item, at ? undefined : label, !!before && before.memberId === theirs(item.message)?.memberId);
  });

  /** `again`: the same person wrote the line above it. */
  function moment({ at, entry, message: index }: GoalMoment<number>, label: string | undefined, again: boolean) {
    const stamp = label ?? clock(at, timeZone);
    if (index === undefined) return <Row key={`entry-${at}-${entry}`} id={`entry-${at}`} time={stamp}><p className="font-medium break-words whitespace-pre-line">{entry}</p></Row>;
    const message = messages[index]!;
    const id = `message-${index}`;
    const row = (children: React.ReactNode, wide = false) => <Row key={id} id={id} time={stamp} wide={wide}><div ref={chat!.track(message.id)} className="min-w-0">{children}</div></Row>;
    if (message.role === "user") {
      const click = clicked(message);
      const author = theirs(index);
      return row(
        <div className={cn("flex flex-col gap-1.5", author ? "items-start" : "items-end")}>
          {author ? <p className={cn("max-w-[85%] text-2sm leading-6 break-words text-muted-foreground", again && "sr-only")}>{author.name}</p> : null}
          {click ? (
            <p
              data-flip={`option-${click.index}-${click.prompt?.options.find((option) => option.label === click.label)?.index}`}
              data-flip-center=""
              className={cn("flex min-h-11 max-w-[85%] items-center rounded-2xl bg-muted px-4 py-2 break-words text-foreground", author ? "rounded-bl-xs" : "rounded-br-xs")}
            >
              {click.label}
            </p>
          ) : chat!.bubble(message, !!author)}
        </div>,
      );
    }
    const prompt = prompts[index];
    if (!prompt) {
      // A batch card that was decided is a message like any other, without the choices it had.
      const batch = parseChatPromptOptions(textOf(message))?.body ?? "";
      return row(webBatchCard(batch) ? <MessageResponse>{batch}</MessageResponse> : chat!.reply(index));
    }
    const batch = webBatchCard(prompt.prompt.body);
    const { intro, heading, details } = batch ? { intro: "", heading: plain(batch.heading), details: batch.rows } : parseApprovalCardContent(prompt.prompt.body);
    if (prompt.prompt.goal) {
      const answer = planAnswer(prompt);
      return row(
        <>
          {intro ? <MessageResponse>{intro}</MessageResponse> : null}
          {index === planning ? <GoalPlanCard key={message.id} surface="goal" plan={prompt.prompt.goal} resolved={prompt} onSelect={choose(index)} className="mt-2" />
            : answer ? (
              <Note done={answer.approved}>
                {answer.approved && answer.cap !== null ? decided("goalsPlanApprovedCap", "goalsTheyApprovedPlanCap", { cap: credits(answer.cap) })
                  : answer.approved ? decided("goalsPlanApproved", "goalsTheyApprovedPlan") : decided("goalsPlanDeclined", "goalsTheyDeclinedPlan")}
              </Note>
            ) : null}
        </>,
        index === planning,
      );
    }
    if ((owner ? batch && index !== held : prompt.paused || batch) && (!rests(index) || prompt.selectedLabel)) return row(chat!.reply(index), true);
    if (prompt.prompt.kind === "choice") {
      const { lead: question, rest } = headline(prompt.prompt.body, locale);
      return <LeadRow key={id} id={String(index)} text={question} rest={<Rest text={rest} />} was time={stamp} />;
    }
    const declined = prompt.selectedLabel === prompt.prompt.options.at(-1)?.label;
    const title = heading.replace(/[?？]$/, "");
    return row(
      <>
        {intro ? <MessageResponse>{intro}</MessageResponse> : null}
        {index === held ? batch ? null : <p className="break-words">{heading}</p> : (
          <Note done={!!prompt.selectedLabel && !declined} detail={details.length ? { open: !!open[id], onToggle: () => toggle(id) } : undefined}>
            {!prompt.selectedLabel ? t("goalsCardExpired", { title }) : declined ? decided("goalsYouDeclined", "goalsTheyDeclined", { title }) : decided("goalsYouApproved", "goalsTheyApproved", { title })}
          </Note>
        )}
        {index !== held && !open[id] ? null : batch ? chat!.reply(index, true) : <CardBody lines={details} className="relative my-2 @max-[640px]/pane:-left-[76px] @max-[640px]/pane:w-[calc(100%+76px)]" />}
      </>,
    );
  }

  const dayRow = (day: GoalDay<number>, label: string, all = false) => {
    const entries = day.moments.flatMap(({ entry }) => entry ?? []);
    const first = day.moments.find(({ message }) => message !== undefined)?.message;
    const lines = entries.length ? all ? entries : entries.slice(-1) : first === undefined ? [] : [messageLine(messages[first]!, clicked(messages[first]!)?.label)];
    const more = day.moments.length > lines.length || !entries.length;
    const key = `day-${day.key}`;
    return (
      <DayRow
        key={key}
        id={key}
        label={label}
        day={weekday(day.at, timeZone, locale)}
        lines={lines}
        quiet={!entries.length}
        // The talk about a new goal stays open, also overnight.
        open={open[key] ?? opens(day)}
        onToggle={more ? () => { stay(); setOpen((current) => ({ ...current, [key]: !(current[key] ?? opens(day)) })); } : undefined}
      >
        {moments(day.moments)}
      </DayRow>
    );
  };
  const dayRows = (list: GoalDay<number>[], all = false, after?: number) => {
    const labels = gutter(list, timeZone, locale, after);
    return list.map((day, index) => dayRow(day, day.key === today ? t("goalsToday") : labels[index]!, all));
  };

  /** Where the owner has buttons, everyone else reads the choices and whether they can answer. */
  const inWords = (options: readonly ChatPromptOption[] = []) => owner && (openPrompt >= 0 || goal!.state === "waiting") ? (
    <>
      {options.length && mayAnswer ? <ol className="mt-3 list-decimal space-y-1 pl-6 text-md leading-[26px]">{options.map(({ index, label }) => <li key={index} className="pl-1 break-words">{label}</li>)}</ol> : null}
      <p className="mt-5 text-md leading-[26px] break-words">{mayAnswer ? t("goalsYouCanAnswer") : t("goalsWaitsForOwner", { name: owner })}</p>
    </>
  ) : null;

  function leadRow({ text, index }: Lead, small: boolean) {
    if (index !== undefined && index === openPrompt) {
      const { prompt } = prompts[index]!;
      const id = String(index);
      const buttons = inWords(prompt.options) ?? <Options index={index} options={prompt.options} onChoose={choose(index)} />;
      if (webBatchCard(prompt.body)) {
        return <Row key={`lead-${id}`} id={`lead-${id}`} wide open><div ref={chat!.track(messages[index]!.id)} className="min-w-0">{chat!.reply(index, !!owner)}{inWords()}</div></Row>;
      }
      if (prompt.kind === "choice") {
        const { lead: question, rest, long } = headline(prompt.body, locale);
        return <LeadRow key={`lead-${id}`} id={id} text={question} rest={<Rest text={rest} />} small={small} long={long} open><div ref={chat!.track(messages[index]!.id)}>{buttons}</div></LeadRow>;
      }
      const { intro, heading, details } = parseApprovalCardContent(prompt.body);
      return (
        <React.Fragment key={`lead-${id}`}>
          {intro ? <Row id={`intro-${id}`}><MessageResponse>{intro}</MessageResponse></Row> : null}
          <LeadRow id={id} text={heading} small={small} long={heading.length > 90} open>
            <div ref={chat!.track(messages[index]!.id)}><CardBody lines={details} className="mt-5" />{buttons}</div>
          </LeadRow>
        </React.Fragment>
      );
    }
    const { lead: title, rest, long } = headline(text, locale);
    const was = moved !== null && !!asked && !behind;
    const why = capped ? goal?.progress ?? "" : rest;
    const line = owner ? "" : held >= 0 ? t("goalsPausedHeld", { title: promptTitle(prompts[held]!.prompt, locale) }) : goal?.state === "paused" && !capped ? t("goalsPausedWhy") : "";
    return (
      <LeadRow
        key="lead-now"
        id={index === undefined ? "now" : String(index)}
        text={capped ? text : title}
        rest={why || line ? <>{why ? <Rest text={why} /> : null}{line ? <p>{line}</p> : null}</> : null}
        small={small}
        long={long}
        was={was}
        time={told && dayKey(told.at, timeZone) !== today ? dateLabel(told.at, timeZone, locale) : undefined}
      >
        {owner ? was ? null : inWords() : capped ? <CapRow credits={goal!.credits!} busy={busy} onRaise={(capCredits) => { moveFocus.current = true; return change({ action: "cap", capCredits }); }} />
          : goal?.state === "paused" ? (
            <Button disabled={busy} focusableWhenDisabled className="mt-5 @max-[640px]/pane:h-10" onClick={() => void act({ action: "resume" })}>
              <Play fill="currentColor" strokeWidth={0} />{t("remindersActionResume")}
            </Button>
          ) : null}
      </LeadRow>
    );
  }

  const firstToday = !!past.length && !!current.length && !!goal;
  const typing = chat && ((chat.waiting && !behind) || chat.browser || chat.failed) ? (
    <Row key="working" id="working">
      <div>
        {chat.waiting && !behind ? (
          <p role="status" className="flex items-center gap-2 text-sm leading-6 text-muted-foreground">
            <span aria-hidden className="flex h-6 items-center gap-1">
              {[0, 1, 2].map((dot) => <span key={dot} className="chat-typing-dot size-1.5 rounded-full bg-muted-foreground" />)}
            </span>
            <span className={chat.pending ? undefined : "sr-only"}>{t(chat.pending ? "chatStillWorking" : "chatWorking")}</span>
          </p>
        ) : null}
        {chat.browser ? (
          <a href={`/browser/${chat.browser}?starting`} target="_blank" rel="noreferrer" className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">{t("browserWatch")}</a>
        ) : null}
        {chat.failed ? <p role="alert" data-failed className="text-sm text-destructive">{t("chatSendError")}</p> : null}
      </div>
    </Row>
  ) : null;

  const plan = goal?.plan ?? [];
  const step = plan.findIndex(({ done }) => !done);
  const tick = goal && !ended ? goal.takeOver ? t("goalsPaused") : goal.state === "active" ? <><p className="tabular-nums">{when(goal)}</p>{goal.watches?.length ? <GoalWatches watches={goal.watches} /> : null}</>
    : owner && (capped || goal.state === "waiting") ? mayAnswer && !capped ? t("goalsTickAnswer") : t("goalsTickOwner", { name: owner })
    : t(capped ? "goalsTickCap" : goal.state === "waiting" ? "goalsTickWaiting" : "goalsTickPaused") : null;
  const [reached, ...terms] = (goal?.doneWhen ?? "").split(/\n+/);
  const side = goal ? (
    <>
      <GoalRoute steps={plan} ended={ended} over={goal.state === "done"} tick={tick} end={reached} endNote={terms.join("\n")} unfolded={unfolded} onUnfold={() => setUnfolded(true)} />
      {goal.credits ? <div className="mt-8"><GoalCredits credits={goal.credits} onEdit={ended || owner ? undefined : () => setDialog("cap")} /></div> : null}
      {goal.takeOver ? null : owner ? <GoalReaders goal={goal} /> : web ? <GoalAudience goal={goal} busy={busy} onChoose={see} onPeople={() => setDialog("people")} /> : null}
    </>
  ) : null;

  const scene = JSON.stringify([goal?.id, goal?.state, plan.map(({ done }) => done), talking, lead?.key, anchored, planning, hidden, open, unfolded, !!away, shown.length, log.length, !!chat?.waiting, goal?.offer]);
  const waiting = !!goal && (goal.state === "waiting" || capped);

  return (
    <Glide scene={scene} className={cn("@container/pane relative", GOAL_NOW[waiting ? "waiting" : goal?.state ?? "active"])} {...chat?.drop}>
      <div ref={root} className="flex min-h-[calc(100svh-var(--above,0px))] flex-col">
        {chat?.dropping}
        {page.inline && !talking ? null : <GoalHeader
          back={goal?.access === "team" ? "/goals?tab=team" : undefined}
          title={goal ? goal.title : t("goalsNewTitle")}
          badge={goal ? <><GoalBadge state={goal.state} theirs={!!owner} capped={capped} className="@max-[900px]/pane:hidden" /><span role="status" className="sr-only">{t(capped ? "goalsCapped" : owner && goal.state === "waiting" ? "goalsWaitsFor" : STATUS[goal.state])}</span></> : null}
          scrolled={scrolled}
          // While Waka starts the approved goal there is no talk left to drop.
          actions={!goal ? page.startOver && talking && !(starting && (working || turn.looking)) ? (
            <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground" onClick={page.startOver}>{t("goalsStartOver")}</Button>
          ) : null : owner ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground @min-[900px]/pane:mr-3">
              <PersonAvatar id={owner} label={owner} className="size-6 text-xs" />
              <span className="max-w-56 truncate @max-[900px]/pane:sr-only">{t("goalsOwner", { name: owner })}</span>
            </p>
          ) : ended ? null : (
            <GoalActions
              // The card of the member's own message leads, so the line that resumes the goal has no place.
              paused={goal.state === "paused"} resumes={openPrompt >= 0 && !capped} busy={busy}
              onPause={() => void act({ action: "pause" })} onResume={() => void act({ action: "resume" })} onStop={() => setDialog("stop")}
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
          "mx-auto grid w-full max-w-[1104px] flex-1 gap-12 px-8 @max-[900px]/pane:grid-cols-1 @max-[900px]/pane:px-6 @max-[640px]/pane:px-4",
          goal ? "grid-cols-[minmax(0,688px)_280px] justify-between" : "grid-cols-[minmax(0,688px)] justify-center",
        )}>
          <div className="flex min-w-0 flex-col">
            {!talking && chat ? <GoalAsk chat={chat} /> : (
              <>
                <div ref={stream} role="log" tabIndex={-1} aria-label={goal?.title ?? t("goalsNewTitle")} className="flex-1 pt-3 pb-5 outline-hidden @max-[640px]/pane:pb-3">
                  {goal && ended ? <GoalResult goal={goal} /> : null}
                  {goal?.earlier ? <Row id="earlier"><Link href={`/goals/${goal.earlier}`} className="justify-self-start text-sm leading-6 text-muted-foreground underline underline-offset-4 hover:text-foreground">{t("goalsEarlier")}</Link></Row> : null}
                  {away ? (
                    <>
                      {before.length ? (
                        <DayRow id="before" label={dateLabel(away.at, timeZone, locale)} lines={[away.before ? t("goalsLastTime", { text: away.before }) : t("goalsBefore")]} quiet open={!!open.before} onToggle={() => toggle("before")}>
                          {dayRows(before)}
                        </DayRow>
                      ) : null}
                      <LeadRow id="away" recap text={awayText(t, away)} rest={goal?.progress && closing?.key !== "standing" ? <Rest text={goal.progress} /> : null}>
                        <div className="relative -left-[84px] mt-4 w-[calc(100%+84px)] @max-[640px]/pane:left-0 @max-[640px]/pane:w-full">{dayRows(past, true, before.length ? away.at : undefined)}</div>
                      </LeadRow>
                      {closing ? leadRow(closing, true) : null}
                    </>
                  ) : (
                    <>
                      {dayRows(past)}
                      {moments(current.filter((item) => !isBelow(item)), firstToday ? t("goalsToday") : undefined)}
                      {lead ? leadRow(lead, false) : null}
                      {moments(current.filter(isBelow))}
                    </>
                  )}
                  {typing}
                  {goal?.offer ? <OfferRow owner={owner} name={goal.offer.name} busy={busy} onAccept={() => void accept()} onEnd={() => void act({ action: "offer", memberId: null })} />
                    : goal?.takeOver ? <TakeOverRow text={goal.takeOver === "returned" ? t("goalsReturnedDesc") : t("goalsTakeOverDesc", { name: goal.owner.name })}><Button disabled={busy} focusableWhenDisabled className="@max-[640px]/pane:h-10" onClick={() => void accept()}>{t(goal.takeOver === "returned" ? "remindersActionResume" : "goalsTakeOver")}</Button></TakeOverRow> : null}
                </div>
                <div className="sticky bottom-0 z-4 bg-background pt-3 pb-6 @max-[640px]/pane:pb-4">
                  {chat ? chat.composer : goal?.slackUrl ? (
                    <a href={goal.slackUrl} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: goal.state === "waiting" ? "default" : "outline" }), "@max-[640px]/pane:h-10 @max-[640px]/pane:w-full")}>
                      <ExternalLink aria-hidden strokeWidth={1.7} />
                      {t(goal.state === "waiting" ? "goalsAnswer" : "goalsOpenThread")}
                    </a>
                  ) : null}
                </div>
              </>
            )}
          </div>
          {goal ? <aside data-enter aria-label={t("goalsFacts")} className="sticky top-16 max-h-[calc(100svh-4rem)] self-start overflow-y-auto px-1 pt-5 pb-8 @max-[900px]/pane:hidden">{side}</aside> : null}
        </div>
      </div>
      {goal ? (
        <>
          <GoalStopDialog open={dialog === "stop"} title={goal.title} onClose={() => setDialog(null)} onStop={() => { setDialog(null); void act({ action: "stop" }); }} />
          <GoalPeopleDialog open={dialog === "people" || dialog === "handover-people"} ended={ended} people={goal.people ?? []} busy={busy} onClose={() => setDialog(dialog === "handover-people" ? "handover" : null)} onSave={share} />
          <GoalHandoverDialog open={dialog === "handover"} people={goal.people ?? []} busy={busy} onClose={() => setDialog(null)} onAdd={() => setDialog("handover-people")} onOffer={offer} />
          <GoalPeopleRemoveDialog open={dialog === "alone" || dialog === "remove"} people={goal.people ?? []} onClose={() => setDialog(null)} onRemove={() => {
            setDialog(null);
            // People first, so that whatever fails after it leaves nobody in the conversation.
            void act({ action: "people", memberIds: [] }, ...(dialog === "alone" && goal.visibility === "org" ? [{ action: "visibility", visibility: "personal" } as const] : []))
              // The button that opened this is gone. Whoever went on to write keeps the focus. The panel is there twice, and the hidden one takes none.
              .then(() => {
                if (document.activeElement?.matches("body, input[type=radio]")) root.current?.querySelectorAll<HTMLElement>("input[type=radio]:checked").forEach((radio) => radio.focus());
              });
          }} />
          <GoalShareDialog open={dialog === "share"} onClose={() => setDialog(null)} onShare={() => { setDialog(null); void act({ action: "visibility", visibility: "org" }); }} />
          {goal.credits ? <GoalCapDialog open={dialog === "cap"} credits={goal.credits} busy={busy} onClose={() => setDialog(null)} onSave={(capCredits) => change({ action: "cap", capCredits })} /> : null}
          {goal.credits ? <GoalCapDialog open={dialog === "accept"} credits={{ used: 0, cap: goal.credits.cap }} busy={busy} onClose={() => setDialog(null)} onSave={(capCredits) => change({ action: "accept", capCredits })} /> : null}
        </>
      ) : null}
    </Glide>
  );
}

const STATUS = { active: "goalsActive", waiting: "goalsWaiting", paused: "goalsPaused", done: "goalsDone", stopped: "goalsStopped" } as const;

/** A message in one line: its first words, else the name of its first file. */
const messageLine = (message: UIMessage, label?: string) =>
  plain(label ?? textOf(message).split("\n").find((line) => plain(line)) ?? "") || message.parts.find((part) => part.type === "file")?.filename || "";

function awayText(t: ReturnType<typeof useLocale>["t"], { days, news }: { days: number; news: readonly unknown[] }) {
  if (days === 1) return t("goalsAwayDay", { count: news.length });
  return t(news.length === 1 ? "goalsAwayOne" : "goalsAway", { days, count: news.length });
}

/** What the member decided on a card, in one line. */
function Note({ done, detail, children }: { done: boolean; detail?: { open: boolean; onToggle: () => void }; children: React.ReactNode }) {
  const { t } = useLocale();
  const Icon = done ? Check : X;
  return (
    <p className="flex items-start gap-2 text-sm leading-6 text-muted-foreground">
      <span aria-hidden className="flex h-6 shrink-0 items-center"><Icon className="size-3.5" /></span>
      <span className="min-w-0 break-words">
        {children}
        {detail ? <> <GoalLink aria-expanded={detail.open} onClick={detail.onToggle}>{t(detail.open ? "goalsHideCard" : "goalsShowCard")}</GoalLink></> : null}
      </span>
    </p>
  );
}

/** What came of the goal, first on the page of one that ended. */
export function GoalResult({ goal, plain: report = false }: { goal: GoalDetail; plain?: boolean }) {
  const { t, locale } = useLocale();
  const credits = useCredits();
  const timeZone = useMemberTimeZone();
  const { lead, rest, long } = headline(goal.result ?? goal.progress ?? "", locale);
  const done = goal.state === "done";
  const day = goal.endedAt ? dateLabel(goal.endedAt, timeZone, locale) : "";
  return (
    <div className={report ? "pt-6" : cn(ROW, WIDE, "pt-8 pb-12")}>
      {report ? null : <Dot large />}
      <div className="min-w-0">
        <h2 tabIndex={-1} data-lead="" className="text-2.5xl leading-[34px] font-semibold tracking-[-0.01em] text-balance break-words outline-hidden"><Clauses text={lead && !long ? lead : goal.title} /></h2>
        <p className="mt-2 text-md leading-[26px] text-muted-foreground tabular-nums">
          {goal.credits ? t(done ? "goalsDoneUsed" : "goalsStoppedUsed", { time: day, used: credits(goal.credits.used) }) : t(done ? "goalsDoneOn" : "goalsStoppedOn", { time: day })}
        </p>
        <Markdown
          source={long ? goal.result ?? goal.progress ?? "" : rest}
          className="mt-5 text-md [&_table]:text-sm [&_td]:border-0 [&_td]:border-t [&_td]:border-divider-subtle [&_td]:h-[41px] [&_td]:py-2 [&_td]:pr-4 [&_td]:pl-0 [&_td]:align-top [&_td:first-child]:font-medium [&_td:nth-child(n+3)]:text-muted-foreground [&_th]:border-0 [&_th]:bg-transparent [&_th]:py-2 [&_th]:pr-4 [&_th]:pl-0 [&_th]:font-normal [&_th]:text-muted-foreground [&_tr:last-child_td]:border-b"
        />
      </div>
    </div>
  );
}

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
          className="field-sizing-content block max-h-[50svh] min-h-[78px] w-full resize-none bg-transparent px-1 text-md leading-[26px] outline-none placeholder:text-subtle-foreground max-md:[font-size:1rem]"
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
        <h1 data-flip="title" className="line-clamp-2 min-w-0 text-sm font-semibold break-words @max-[900px]/pane:line-clamp-3 @max-[900px]/pane:text-md @max-[900px]/pane:leading-5">{title}</h1>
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
  if (!owner) return (
    <Row id="offer" className="mt-4">
      <p className="min-w-0 text-sm leading-6 break-words text-muted-foreground">{t("goalsOffered", { name })} <GoalLink disabled={busy} onClick={onEnd}>{t("goalsOfferTakeBack")}</GoalLink></p>
    </Row>
  );
  return (
    <TakeOverRow text={t("goalsOffer", { name: owner })}>
      <Button disabled={busy} focusableWhenDisabled className="@max-[640px]/pane:h-10" onClick={onAccept}>{t("goalsOfferAccept")}</Button>
      <Button variant="outline" disabled={busy} focusableWhenDisabled className="@max-[640px]/pane:h-10" onClick={onEnd}>{t("goalsOfferDecline")}</Button>
    </TakeOverRow>
  );
}

/** What changes for whoever takes the goal over, above the buttons that decide. */
function TakeOverRow({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <Row id="offer" wide className="mt-4">
      <div className="min-w-0">
        <p className="max-w-[560px] leading-[26px] text-pretty break-words">{text}</p>
        <div className="mt-3 flex flex-wrap gap-2">{children}</div>
      </div>
    </Row>
  );
}

/** Pause, hand over and stop. A paused goal is resumed from the line that says so, or from here while something else leads. */
function GoalActions({ paused, resumes, busy, onPause, onResume, onHandover, onStop }: {
  paused: boolean; resumes: boolean; busy: boolean; onPause: () => void; onResume: () => void; onHandover?: () => void; onStop: () => void;
}) {
  const { t } = useLocale();
  const actions = [
    ...(!paused ? [{ key: "pause", name: t("remindersActionPause"), Icon: Pause, size: "size-4", run: onPause }]
      : resumes ? [{ key: "resume", name: t("remindersActionResume"), Icon: Play, size: "size-4", run: onResume }] : []),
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
            {actions.map(({ key, name, Icon, size, run }) => <DropdownMenuItem key={key} disabled={busy} onClick={run} className="h-9"><Icon fill="currentColor" strokeWidth={0} className={size} />{name}</DropdownMenuItem>)}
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
