"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, ChevronRight, Copy, ExternalLink, Plus } from "lucide-react";
import { cn } from "cn";

import { Clauses, GOAL_NOW, GoalTrack, goalEnded, useGoalWhen, useNow } from "@/components/goal-parts";
import { NewGoalView } from "@/components/goal-view";
import { PageLoadError } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { useWarmLink } from "@/components/workbench-state";
import { GoalListSkeleton } from "@/components/workbench-loading";
import { useGoals } from "@/hooks/use-goals";
import { errorCopyKey } from "@/lib/error-copy";
import { headline, plain, waited } from "@/lib/goal-days";
import type { GoalSummary } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import { loadErrorText } from "@/lib/org-data";
import { useCopy } from "@/lib/use-copy";

/** The member's goals: first what waits for them, then the rest, then what teammates share with them or show the team. */
export function GoalListView() {
  const { t } = useLocale();
  const pathname = usePathname();
  const { data: page, error, reload } = useGoals();
  // The first goal begins right on the empty list. Its talk then has an address of its own.
  const begins = pathname === "/goals" && !!page?.webGoals && !page.goals.length;
  // A teammate can share a goal while this person writes theirs. What they wrote stays until they leave the page.
  const [writing, setWriting] = React.useState(begins);
  if (begins ? !writing : writing && pathname !== "/goals") setWriting(begins);
  if (pathname !== "/goals" || begins || writing) return <NewGoalView inline />;
  if (page) return <GoalPageBody>{page.goals.length ? <Goals {...page} /> : <SlackOnly slackUrl={page.slackUrl} />}</GoalPageBody>;
  return error
    ? <GoalPageBody><PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(error))) })} onRetry={() => void reload()} /></GoalPageBody>
    : <GoalListSkeleton />;
}

function GoalPageBody({ children }: { children: React.ReactNode }) {
  return <div className="@container/pane"><div className="mx-auto w-full max-w-[960px] px-8 py-12 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-6">{children}</div></div>;
}

const TITLE = "min-w-0 flex-1 text-2.5xl leading-9 font-semibold tracking-[-0.01em] text-balance";

function Goals({ goals, slackUrl, webGoals }: { goals: GoalSummary[]; slackUrl: string | null; webGoals: boolean }) {
  const { t } = useLocale();
  const mine = goals.filter((goal) => goal.mine);
  const waiting = mine.filter((goal) => goal.state === "waiting").sort((a, b) => (a.waitingSince ?? "").localeCompare(b.waitingSince ?? ""));
  const active = mine.filter((goal) => goal.state === "active");
  const open = [...active, ...mine.filter((goal) => goal.state === "paused")];
  const running = goals.filter((goal) => !goalEnded(goal));
  const shared = running.filter((goal) => goal.access === "participant");
  const team = running.filter((goal) => goal.access === "team");
  const ended = goals.filter(goalEnded);
  // A shared goal that waits for its owner is still in progress for everyone else.
  const count = waiting.length || active.length + shared.filter((goal) => goal.state !== "paused").length;
  const title = !count ? t("goalsHeadNone")
    : t(waiting.length ? count === 1 ? "goalsHeadWaitingOne" : "goalsHeadWaiting" : count === 1 ? "goalsHeadActiveOne" : "goalsHeadActive", { count });
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <h1 className={TITLE}>{title}</h1>
        <div className="flex gap-2">
          {slackUrl && mine.some((goal) => goal.app === "slack") ? <SlackButton href={slackUrl} /> : null}
          {webGoals ? <Link href="/goals/new" className={buttonVariants()}><Plus aria-hidden strokeWidth={1.7} />{t("goalsNew")}</Link> : null}
        </div>
      </div>
      {waiting.length ? <ul className="mt-5 divide-y divide-border border-y border-border @max-[640px]/pane:mt-3">{waiting.map((goal) => <WaitingRow key={goal.id} goal={goal} />)}</ul> : null}
      <div className={cn("space-y-10 @max-[640px]/pane:space-y-8", waiting.length ? "mt-10 @max-[640px]/pane:mt-8" : "mt-8")}>
        {/* Without anything from teammates one panel holds it all. */}
        <GoalGroup goals={shared.length || team.length ? open : [...open, ...ended]} />
        <GoalGroup title={t("goalsShared")} goals={shared} />
        <GoalGroup title={t("goalsTeam")} goals={team} />
        {shared.length || team.length ? <GoalGroup title={t("goalsEnded")} goals={ended} /> : null}
      </div>
    </>
  );
}

/** A goal that waits for the member leads with its question. */
function WaitingRow({ goal }: { goal: GoalSummary }) {
  const { t, locale } = useLocale();
  const now = useNow();
  const href = `/goals/${goal.id}`;
  const warm = useWarmLink(href);
  const lead = goal.waitingFor ? headline(goal.waitingFor, locale).lead : goal.title;
  return (
    <li>
      <Link
        href={href}
        {...warm}
        className="group/row grid min-h-[86px] grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-6 gap-y-1 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <strong className="line-clamp-3 text-lg leading-[26px] font-semibold text-balance break-words transition-colors duration-150 group-hover/row:text-primary group-active/row:text-primary-hover"><Clauses text={lead} /></strong>
        <span className="col-start-1 text-2sm break-words text-muted-foreground">
          {goal.waitingSince ? t("goalsWaited", { title: goal.title, time: waited(goal.waitingSince, now, locale) }) : goal.title}
        </span>
        <span className="col-start-2 row-span-2 row-start-1 flex items-center gap-1 text-sm font-medium text-primary">
          <span className="@max-[640px]/pane:sr-only">{t(goal.approval ? "goalsActReview" : "goalsActAnswer")}</span>
          <ChevronRight aria-hidden className="-mr-1 size-4" strokeWidth={1.7} />
        </span>
      </Link>
    </li>
  );
}

function GoalGroup({ title, goals }: { title?: string; goals: GoalSummary[] }) {
  const id = React.useId();
  if (!goals.length) return null;
  return (
    <section aria-labelledby={title ? id : undefined}>
      {title ? <h2 id={id} className="mb-3 text-sm font-medium text-muted-foreground">{title}</h2> : null}
      <ul className="divide-y divide-divider-subtle overflow-hidden rounded-xl border border-border bg-card dark:divide-border">
        {goals.map((goal) => <GoalRow key={goal.id} goal={goal} />)}
      </ul>
    </section>
  );
}

function GoalRow({ goal }: { goal: GoalSummary }) {
  const when = useGoalWhen();
  const href = `/goals/${goal.id}`;
  const warm = useWarmLink(href);
  const ended = goalEnded(goal);
  const about = [!goal.mine && goal.owner.name, plain(goal.progress ?? "")].filter(Boolean).join(" · ");
  return (
    <li className={GOAL_NOW[goal.state]}>
      <Link
        href={href}
        {...warm}
        className="grid grid-cols-[minmax(0,1fr)_160px_176px] items-center gap-x-6 px-5 py-3 text-sm @min-[640px]/pane:min-h-[71px] transition-colors duration-150 hover:bg-row-hover active:bg-accent focus-visible:rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @max-[640px]/pane:grid-cols-[minmax(0,1fr)_auto] @max-[640px]/pane:gap-x-4 @max-[640px]/pane:gap-y-2 @max-[640px]/pane:px-4 @max-[640px]/pane:py-4"
      >
        <span className="min-w-0 @max-[640px]/pane:col-span-2">
          <strong className={cn("block font-medium break-words", ended && "text-muted-foreground")}>{goal.title}</strong>
          {about ? <span className="mt-0.5 line-clamp-2 text-2sm break-words text-muted-foreground">{about}</span> : null}
        </span>
        <GoalTrack done={Array.from({ length: goal.steps.total }, (_, index) => index < goal.steps.done)} />
        <span className="text-right text-2sm text-muted-foreground tabular-nums">{when(goal)}</span>
      </Link>
    </li>
  );
}

function SlackButton({ href }: { href: string }) {
  const { t } = useLocale();
  return <a href={href} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline" })}><ExternalLink aria-hidden strokeWidth={1.7} />{t("goalsOpenSlack")}</a>;
}

/** Without goals in web chat the first one starts in Slack. */
function SlackOnly({ slackUrl }: { slackUrl: string | null }) {
  const { t } = useLocale();
  const { copied, copy } = useCopy();
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <h1 className={TITLE}>{t("navGoals")}</h1>
        {slackUrl ? <SlackButton href={slackUrl} /> : null}
      </div>
      <p className="mt-2 max-w-[560px] text-md leading-[26px] text-muted-foreground">{t("goalsEmpty")}</p>
      <div className="mt-6 flex items-center gap-3 border-y border-border py-3">
        <p className="min-w-0 flex-1 text-sm break-words">{t("goalsExample")}</p>
        <Button variant="ghost" size="sm" onClick={() => void copy(t("goalsExample"), "example")}>
          {copied ? <Check /> : <Copy />}
          <span aria-live="polite">{t(copied ? "chatCopied" : "chatCopyReply")}</span>
        </Button>
      </div>
    </>
  );
}
