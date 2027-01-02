"use client";

import * as React from "react";
import { ChevronDown, FileText } from "lucide-react";
import { cn } from "cn";

import { useCredits } from "@/components/starter-reward";
import { Badge } from "@/components/ui/badge";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useNow } from "@/hooks/use-now";
import { dateLabel, soon, waited } from "@/lib/goal-days";
import type { GoalDetail, GoalState, GoalSummary, GoalWatch } from "@/lib/goals";
import { useLocale, type TranslationKey } from "@/lib/i18n";

export function GoalHistoryNotice({ goal }: { goal: GoalDetail }) {
  const { t } = useLocale();
  if (!goal.mine || (!goal.historyLost && !goal.partialHistory)) return null;
  return <p role="status" className="text-sm text-muted-foreground">{t(goal.historyLost ? "goalsHistoryLost" : "goalsHistoryPartial")}</p>;
}

/** The server lists retained deliveries independently of the messages still visible in chat. */
export function GoalDeliveryLinks({ goal }: { goal: Pick<GoalDetail, "deliveries" | "result"> }) {
  return goal.deliveries?.filter(file => !goal.result?.includes(file.url)).map(file => (
    <a key={file.url} href={file.url} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-row-hover">
      <FileText aria-hidden className="size-4 shrink-0" /><span className="break-all">{file.filename}</span>
    </a>
  ));
}

/** The color of "now", the only color on a goal. It follows what moves the goal next. */
export const GOAL_NOW: Record<GoalState, string> = {
  active: "[--now:var(--primary)]",
  waiting: "[--now:var(--warning-dot)]",
  paused: "[--now:var(--subtle-foreground)]",
  stopped: "[--now:var(--subtle-foreground)]",
  done: "[--now:var(--success-dot)]",
};

const STATE: Record<GoalState, { key: TranslationKey; variant: "info" | "warning" | "secondary" | "success" }> = {
  active: { key: "goalsActive", variant: "info" },
  waiting: { key: "goalsWaiting", variant: "warning" },
  paused: { key: "goalsPaused", variant: "secondary" },
  done: { key: "goalsDone", variant: "success" },
  stopped: { key: "goalsStopped", variant: "secondary" },
};

/** `theirs` is a goal of someone else: what waits there waits for its owner. `capped` waits for more credits. */
export function GoalBadge({ state, theirs, capped, className }: { state: GoalState; theirs?: boolean; capped?: boolean; className?: string }) {
  const { t } = useLocale();
  if (capped) return <Badge variant="warning" className={className}>{t("goalsCapped")}</Badge>;
  return <Badge variant={STATE[state].variant} className={className}>{t(theirs && state === "waiting" ? "goalsWaitsFor" : STATE[state].key)}</Badge>;
}

export const goalEnded = (goal: Pick<GoalSummary, "state">) => goal.state === "done" || goal.state === "stopped";
/** Its checks take no answer: once a paused goal goes on their cards are open again, and after its end they stay closed. */
export const goalRests = (goal: Pick<GoalSummary, "state">) => goal.state === "paused" || goalEnded(goal);
/** At its cap a goal is paused, but only the person can end that, so it reads as waiting for them. */
export const goalCapped = ({ state, pausedFor, credits }: Pick<GoalDetail, "state" | "pausedFor" | "credits">) =>
  state === "paused" && pausedFor !== "owner" && pausedFor !== "access" && !!credits && credits.used >= credits.cap;

/** Matches server appendLog truncation in packages/db/src/goals.ts (entries > 500 chars -> 499 + ellipsis). */
function goalResultLogText(result: string): string {
  return result.length > 500 ? `${result.slice(0, 499)}…` : result;
}

function matchesResultLogEntry(logText: string, resultText: string): boolean {
  if (!resultText) return false;
  if (logText === goalResultLogText(resultText)) return true;
  const trimmedResult = resultText.trim();
  return Boolean(trimmedResult) && logText.trim() === goalResultLogText(trimmedResult);
}

const RESULT_LOG_WINDOW_MS = 2 * 60_000;

/**
 * Filter chronological goal log lines so any finish entry already shown as a `:result` assistant reply
 * (including across multiple finish -> reopen cycles) or synthesized from `currentResult` is shown only once,
 * without removing normal progress lines.
 */
export function visibleGoalLogLines(
  logNewestFirst: readonly { at: string; text: string }[],
  resultMessages: readonly { at?: number | null; text: string }[],
  currentResult: string | null | undefined,
): { at: number; text: string }[] {
  const lines = [...logNewestFirst].reverse().map(({ at, text }) => ({ at: Date.parse(at), text }));
  const hidden = new Set<number>();

  for (const reply of resultMessages) {
    let bestIndex = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < lines.length; i += 1) {
      if (hidden.has(i)) continue;
      const line = lines[i]!;
      if (!matchesResultLogEntry(line.text, reply.text)) continue;
      if (typeof reply.at === "number" && Number.isFinite(reply.at) && Number.isFinite(line.at)) {
        const distance = Math.abs(reply.at - line.at);
        if (distance > RESULT_LOG_WINDOW_MS) continue;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = i;
        }
      } else if (bestIndex < 0) {
        bestIndex = i;
      }
    }
    if (bestIndex >= 0) hidden.add(bestIndex);
  }

  // Fallback for finished goals without a `:result` message (e.g. Slack goals or failed reply delivery).
  if (currentResult && lines.length > 0) {
    const lastIndex = lines.length - 1;
    if (!hidden.has(lastIndex) && matchesResultLogEntry(lines[lastIndex]!.text, currentResult)) {
      hidden.add(lastIndex);
    }
  }

  return lines.filter((_, index) => !hidden.has(index));
}

/** What a goal does next, in a few words. */
export function useGoalWhen() {
  const { t, locale } = useLocale();
  const timeZone = useMemberTimeZone();
  const now = useNow();
  /** `since`: say how long a goal has waited instead of for whom. */
  return (goal: GoalSummary, since = false) => {
    if (goal.endedAt) return t(goal.state === "done" ? "goalsDoneOn" : "goalsStoppedOn", { time: dateLabel(goal.endedAt, timeZone, locale) });
    if (since && goal.waitingSince) return t("goalsWaitedFor", { time: waited(goal.waitingSince, now, locale) });
    if (goal.state === "waiting") return t(goal.mine ? "goalsWaiting" : "goalsWaitsFor");
    if (goal.state === "paused") return t("goalsPaused");
    return goal.nextCheckAt ? t("goalsNextCheck", { time: soon(goal.nextCheckAt, now, timeZone, locale) }) : t("goalsActive");
  };
}

/** Chinese breaks a headline between clauses, not inside a word. */
export function Clauses({ text }: { text: string }) {
  if (!/[，。、：]/.test(text)) return text;
  return (text.match(/[^，。、：]+[，。、：]?|[，。、：]/g) ?? []).map((clause, index) => <span key={index} className="inline-block">{clause}</span>);
}

/** The plan as one short line. */
export function GoalTrack({ done, className }: { done: readonly boolean[]; className?: string }) {
  const { t } = useLocale();
  if (!done.length) return <span className={className} />;
  const current = done.indexOf(false);
  const dot = <span data-flip="now-track" className="absolute -top-[3px] left-[calc(50%-4px)] size-2 rounded-full bg-(--now) transition-colors duration-200 group-last/last:right-0 group-last/last:left-auto" />;
  return (
    <span
      role="img"
      aria-label={current < 0 ? t("goalsAllDone") : t("goalsStepOf", { step: current + 1, count: done.length })}
      className={cn("relative flex h-2 items-center gap-0.5", className)}
    >
      {done.map((past, index) => (
        <span key={index} className={cn("relative h-0.5 flex-1 transition-colors duration-200", past ? "bg-foreground" : "bg-input", current < 0 && "group/last")}>
          {index === current ? <span className="absolute inset-y-0 right-1/2 left-0 bg-foreground" /> : null}
          {index === (current < 0 ? done.length - 1 : current) ? dot : null}
        </span>
      ))}
    </span>
  );
}

/** A finger needs more room than the words take. */
const TOUCH = "relative pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-2.5";

const STEP = "relative grid grid-cols-[12px_minmax(0,1fr)] gap-x-4 pb-4 last:pb-0";
/** From this step to the next. The last one ends the line. */
function Rail({ past = false }: { past?: boolean }) {
  return <span aria-hidden className={cn("absolute top-2.5 -bottom-2.5 left-[5px] w-0.5 transition-colors duration-200", past ? "bg-foreground" : "bg-input")} />;
}
const Now = () => <span aria-hidden data-flip="now-side" className="relative z-1 mt-1 size-3 rounded-full bg-(--now) transition-colors duration-200" />;

/** A long plan folds: the step before the current one and the next two stay. A single step is not worth folding. */
const FOLD_OVER = 6;

/** The plan as the line a goal is on, from its first step to what counts as done. */
export function GoalRoute({ steps, planned = false, ended = false, over = false, tick, end, endNote, unfolded, onUnfold }: {
  steps: readonly { step: string; done: boolean }[];
  /** Nothing of it has happened yet. */
  planned?: boolean;
  ended?: boolean;
  /** The goal reached its end. */
  over?: boolean;
  /** What moves the goal next, under the current step. */
  tick?: React.ReactNode;
  end: React.ReactNode;
  endNote?: React.ReactNode;
  unfolded?: boolean;
  onUnfold?: () => void;
}) {
  const { t } = useLocale();
  const count = steps.length;
  const current = planned ? -1 : steps.findIndex((step) => !step.done);
  const all = planned || unfolded || count <= FOLD_OVER;
  const before = all ? 0 : (current < 0 ? count : current) - 1;
  const from = before > 1 ? before : 0;
  const to = all || current < 0 || current + 4 >= count ? count : current + 3;
  // Once every step is done the goal goes on from the last one.
  const at = current < 0 ? count - 1 : current;
  const fold = (key: TranslationKey, hidden: number, past = false) => (
    <li className={STEP}>
      <Rail past={past} />
      <button
        type="button"
        onClick={onUnfold}
        className={cn(TOUCH, "col-start-2 flex items-center gap-1 justify-self-start rounded-xs text-2sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")}
      >
        {t(key, { count: hidden })}
        <ChevronDown aria-hidden className="size-3" />
      </button>
    </li>
  );
  return (
    <ol className="text-sm">
      {from > 0 ? fold("goalsFoldDone", from, true) : null}
      {steps.slice(from, to).map(({ step, done }, offset) => {
        const index = from + offset;
        const past = done && !planned;
        const now = index === current;
        return (
          <React.Fragment key={index}>
            <li data-flip={planned ? undefined : `step-${index}`} className={STEP} aria-current={now ? "step" : undefined}>
              <Rail past={past} />
              {now ? <Now /> : (
                <span aria-hidden className={cn("relative z-1 mx-auto mt-1.5 size-2 rounded-full", past ? "bg-foreground" : "border-2 border-input-hover bg-(--surface,var(--background))")} />
              )}
              <span className={cn("min-w-0 break-words text-pretty", now ? "text-md leading-5 font-semibold" : planned ? "text-foreground" : "text-muted-foreground")}>
                {step}
                {past ? <span className="sr-only"> ({t("goalsDone")})</span> : null}
              </span>
            </li>
            {index === at && !ended && tick ? (
              <li data-enter="late" className={cn(STEP, "pt-0.5 text-2sm")}>
                <Rail />
                <span aria-hidden className="absolute top-[11px] left-px z-1 h-0.5 w-2.5 bg-foreground" />
                <div className="col-start-2 min-w-0 break-words">{tick}</div>
              </li>
            ) : null}
          </React.Fragment>
        );
      })}
      {to < count ? fold("goalsFoldLeft", count - to) : null}
      <li data-flip={planned ? undefined : "end"} className={STEP}>
        {over ? <Now /> : <span aria-hidden className="relative z-1 mt-1 size-3 rounded-full border-2 border-foreground bg-(--surface,var(--background))" />}
        <div className="min-w-0 break-words">
          <p className="font-medium text-pretty">{end}</p>
          {endNote ? <p className="text-2sm text-pretty whitespace-pre-line text-muted-foreground">{endNote}</p> : null}
        </div>
      </li>
    </ol>
  );
}

/** How far the rest of the cap may reach. `brief` leaves out that work after an approval counts too. */
export function GoalChecksLeft({ checksLeft, brief = false, className }: { checksLeft?: number; brief?: boolean; className?: string }) {
  const { t } = useLocale();
  const format = useCredits();
  if (checksLeft === undefined) return null;
  return (
    <span className={cn("block text-pretty text-muted-foreground", className)}>
      {checksLeft ? t("goalsChecksLeft", { count: format(checksLeft) }) : t("goalsChecksNone")}
      {brief ? null : <span className="block">{t("goalsChecksApproval")}</span>}
    </span>
  );
}

export function GoalCredits({ credits: { used, cap, checksLeft, talk }, onEdit }: { credits: NonNullable<GoalDetail["credits"]>; onEdit?: () => void }) {
  const { t } = useLocale();
  const format = useCredits();
  return (
    <section className="text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-2sm font-medium text-muted-foreground">{t("goalsCredits")}</h2>
        <span className="text-muted-foreground tabular-nums"><b className="font-medium text-foreground">{format(used)}</b> / {format(cap)}</span>
      </div>
      <div aria-hidden className="my-2 h-0.5 overflow-hidden bg-input">
        <div className="h-full origin-left bg-foreground transition-transform duration-250 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none" style={{ transform: `scaleX(${cap ? Math.min(1, used / cap) : 1})` }} />
      </div>
      {onEdit ? <GoalLink onClick={onEdit}>{t("goalsCapEdit")}</GoalLink> : null}
      <GoalChecksLeft checksLeft={checksLeft} className="mt-2 text-2sm" />
      {talk ? (
        <p className="mt-2 flex items-baseline justify-between gap-3 text-2sm text-muted-foreground">
          <span className="text-pretty">{t("goalsTalk")}</span><span className="tabular-nums">{format(talk)}</span>
        </p>
      ) : null}
    </section>
  );
}

/** A small action that stays in the text. */
export function GoalLink({ className, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(TOUCH, "rounded-xs text-2sm text-primary underline-offset-4 hover:underline active:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", className)}
      {...props}
    />
  );
}

const WATCH_KEYS: Record<GoalWatch["on"], TranslationKey> = {
  email: "goalsWatchEmail",
  reply: "goalsWatchReply",
  message: "goalsWatchMessage",
  event: "goalsWatchEvent",
};

/** What continues the goal before its next check, in one line. */
export function GoalWatches({ watches }: { watches: readonly GoalWatch[] }) {
  const { t, locale } = useLocale();
  const names = watches.map(({ on, name }) => t(WATCH_KEYS[on], { name }));
  return <p className="text-muted-foreground">{t("goalsWatches", { list: new Intl.ListFormat(locale, { type: "disjunction" }).format(names) })}</p>;
}

/** Whether motion is off for this person. */
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function measure(root: HTMLElement) {
  const places = new Map<string, DOMRect>();
  for (const element of root.querySelectorAll<HTMLElement>("[data-flip]")) {
    const rect = element.getBoundingClientRect();
    if (rect.width && !places.has(element.dataset.flip!)) places.set(element.dataset.flip!, rect);
  }
  return places;
}

/**
 * Moves what changed its place and fades in what is new. Elements with the same `data-flip` before and after are the same
 * thing, also when another component draws them. `scene` names the arrangement: text that only grows does not move anything.
 */
export class Glide extends React.Component<React.ComponentProps<"div"> & { scene: string }> {
  private readonly root = React.createRef<HTMLDivElement>();
  private readonly seen = new WeakSet<Element>();

  override componentDidMount() {
    for (const element of this.root.current!.querySelectorAll("[data-enter]")) this.seen.add(element);
  }

  override getSnapshotBeforeUpdate({ scene }: { scene: string }) {
    return scene === this.props.scene || still() ? null : measure(this.root.current!);
  }

  override componentDidUpdate(_props: unknown, _state: unknown, before: Map<string, DOMRect> | null) {
    const root = this.root.current!;
    const quiet = still();
    for (const element of root.querySelectorAll<HTMLElement>("[data-enter]")) {
      if (this.seen.has(element)) continue;
      this.seen.add(element);
      const late = element.dataset.enter === "late";
      if (!quiet) element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: late ? 140 : 180, delay: late ? 100 : 0, easing: "ease-out", fill: "backwards" });
    }
    if (!before) return;
    const moved = new Map<Element, { x: number; y: number }>();
    const taken = new Set<string>();
    for (const element of root.querySelectorAll<HTMLElement>("[data-flip]")) {
      const id = element.dataset.flip!;
      const from = before.get(id);
      const rect = element.getBoundingClientRect();
      if (!from || !rect.width || taken.has(id)) continue;
      taken.add(id);
      const move = { x: from.left - rect.left, y: from.top - rect.top };
      const parent = element.parentElement?.closest("[data-flip]");
      const carried = (parent && moved.get(parent)) ?? { x: 0, y: 0 };
      moved.set(element, move);
      const x = move.x - carried.x, y = move.y - carried.y;
      if (Math.abs(x) + Math.abs(y) <= 1) continue;
      element.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
  }

  override render() {
    const { scene, ...props } = this.props;
    void scene;
    return <div ref={this.root} {...props} />;
  }
}
