"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, ChevronRight, Copy, ExternalLink, Plus } from "lucide-react";
import { cn } from "cn";

import { Clauses, GOAL_NOW, GoalTrack, goalEnded, useGoalWhen } from "@/components/goal-parts";
import { NewGoalView } from "@/components/goal-view";
import { PageLoadError } from "@/components/page-header";
import { useCredits } from "@/components/starter-reward";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UnifiedGoalsView } from "@/components/unified-goals-view";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { GoalListSkeleton } from "@/components/workbench-loading";
import { useChannelGoals, useGoals, useTeamGoals } from "@/hooks/use-goals";
import { useNow } from "@/hooks/use-now";
import { useTabParam } from "@/hooks/use-tab-param";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { headline, plain, waited } from "@/lib/goal-days";
import { waitsLong, type GoalSummary, type PrivateGoals, type TeamGoal } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import { loadErrorText } from "@/lib/org-data";
import { useCopy } from "@/lib/use-copy";

/** The member's goals. An admin switches between theirs and the team's. */
export function GoalListView() {
  const { t } = useLocale();
  const pathname = usePathname();
  const { role, unifiedGoals } = useWorkbenchOrg();
  const [requested, changeTab] = useTabParam("mine");
  const admin = isOrgAdminRole(role), listed = pathname === "/goals";
  if (unifiedGoals && listed) return <UnifiedGoalsView />;
  const team = admin && listed && requested === "team";
  return (
    // The new goal's page is as tall as the screen, less the 60px that the switch takes.
    <div className={cn(admin && listed && "[--above:60px]")}>
      {admin && listed ? (
        // The page below starts with empty space, which would lie over the switch.
        <div className="@container/pane relative z-1">
          <div className="mx-auto w-full max-w-[1040px] px-8 pt-12 @min-[640px]/pane:-mb-6 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-4">
            <Tabs value={team ? "team" : "mine"} onValueChange={changeTab}>
              <TabsList aria-label={t("navGoals")}>
                <TabsTrigger value="mine">{t("goalsMine")}</TabsTrigger>
                <TabsTrigger value="team">{t("goalsTeam")}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </div>
      ) : null}
      {team ? <TeamGoalList /> : <OwnGoalList listed={listed} admin={admin} />}
    </div>
  );
}

/** First what waits for the member, then the rest, then what teammates share with them or show the team. */
function OwnGoalList({ listed, admin }: { listed: boolean; admin: boolean }) {
  const { data, error, reload } = useGoals();
  // An admin finds the goals of others under Team.
  const channels = useChannelGoals(listed && !admin);
  const goals = admin ? data?.goals.filter((goal) => goal.access !== "team") : data?.goals.concat(channels.data?.goals ?? []);
  const page = data && goals && (admin || goals.length || channels.data || channels.error) ? { ...data, goals } : undefined;
  // The first goal begins right on the empty list. Its talk then has an address of its own.
  const begins = listed && !!page?.webGoals && !page.goals.length;
  // A teammate can share a goal while this person writes theirs. What they wrote stays until they leave the page.
  const [writing, setWriting] = React.useState(begins);
  if (begins ? !writing : writing && !listed) setWriting(begins);
  if (!listed || begins || writing) return <NewGoalView inline />;
  if (page) return <GoalPageBody>{page.goals.length ? <Goals {...page} /> : <SlackOnly slackUrl={page.slackUrl} />}</GoalPageBody>;
  return error ? <GoalsFailed error={error} reload={reload} /> : <GoalListSkeleton />;
}

function GoalsFailed({ error, reload }: { error: Error; reload: () => Promise<unknown> }) {
  return <GoalPageBody><PageLoadError error={loadErrorText(error)} onRetry={() => void reload()} /></GoalPageBody>;
}

function GoalPageBody({ children }: { children: React.ReactNode }) {
  return <div className="@container/pane"><div className="mx-auto w-full max-w-[1040px] px-8 py-12 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-4">{children}</div></div>;
}

const TITLE = "min-w-0 flex-1 text-2.5xl leading-9 font-semibold tracking-[-0.01em] text-balance";

/** The page's name, what stands out under it, and what can be begun here. */
function GoalsHead({ note, webGoals, children }: { note: string; webGoals?: boolean; children?: React.ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-1">
        <h1 className={TITLE}>{t("navGoals")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{note}</p>
      </div>
      <div className="flex gap-2">
        {children}
        {webGoals ? <Link href="/goals/new" className={buttonVariants()}><Plus aria-hidden strokeWidth={1.7} />{t("goalsNew")}</Link> : null}
      </div>
    </div>
  );
}

/** What the team works on, in the order the server gives. Of a private goal an admin gets only its place in a number. */
function TeamGoalList() {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { data, error, reload } = useTeamGoals();
  const own = useGoals();
  const long = (data?.goals.filter((goal) => waitsLong(goal)).length ?? 0) + (data?.private.reduce((sum, person) => sum + person.waitingLong, 0) ?? 0);
  const loaded = data !== undefined;
  const visit = React.useEffectEvent(() => trackProductEvent("waka_team_goals_opened", {
    org_id: orgId, goal_count: data!.goals.length, private_count: data!.private.reduce((sum, person) => sum + person.open, 0), waiting_count: long,
  }));
  React.useEffect(() => { if (loaded) visit(); }, [loaded]);
  if (!data) return error ? <GoalsFailed error={error} reload={reload} /> : <GoalListSkeleton />;
  const open = data.goals.filter((goal) => !goalEnded(goal));
  const count = long || open.length + data.private.reduce((sum, person) => sum + person.open, 0);
  return (
    <GoalPageBody>
      <GoalsHead webGoals={own.data?.webGoals} note={count ? t(long ? count === 1 ? "goalsHeadLongOne" : "goalsHeadLong" : count === 1 ? "goalsHeadOpenOne" : "goalsHeadOpen", { count }) : t("goalsHeadNone")} />
      <div className="mt-8 space-y-10 @max-[640px]/pane:space-y-8">
        <GoalGroup goals={open} team />
        {data.private.length ? <Panel title={t("goalsPrivate")}>{data.private.map((person, index) => <PrivateRow key={index} person={person} />)}</Panel> : null}
        <GoalGroup title={t("goalsEnded")} goals={data.goals.filter(goalEnded)} team />
      </div>
    </GoalPageBody>
  );
}

function Goals({ goals, slackUrl, webGoals }: { goals: GoalSummary[]; slackUrl: string | null; webGoals: boolean }) {
  const { t } = useLocale();
  // Someone who left the team and came back finds their goals here again, to go on with them.
  const mine = goals.filter((goal) => goal.mine || goal.takeOver === "returned");
  const waiting = mine.filter((goal) => goal.state === "waiting").sort((a, b) => (a.waitingSince ?? "").localeCompare(b.waitingSince ?? ""));
  const active = mine.filter((goal) => goal.state === "active");
  const open = [...active, ...mine.filter((goal) => goal.state === "paused")];
  const running = goals.filter((goal) => !goalEnded(goal));
  const shared = running.filter((goal) => goal.access === "participant");
  const team = running.filter((goal) => goal.access === "team" && goal.takeOver !== "returned");
  const ended = goals.filter(goalEnded).sort((a, b) => b.endedAt!.localeCompare(a.endedAt!));
  // A shared goal that waits for its owner is still in progress for everyone else.
  const count = waiting.length || active.length + shared.filter((goal) => goal.state !== "paused").length;
  const note = !count ? t("goalsHeadNone")
    : t(waiting.length ? count === 1 ? "goalsHeadWaitingOne" : "goalsHeadWaiting" : count === 1 ? "goalsHeadActiveOne" : "goalsHeadActive", { count });
  return (
    <>
      <GoalsHead note={note} webGoals={webGoals}>
        {slackUrl && mine.some((goal) => goal.app === "slack") ? <SlackButton href={slackUrl} /> : null}
      </GoalsHead>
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
  const lead = goal.waitingFor ? headline(goal.waitingFor, locale) : goal.title;
  return (
    <li>
      <Link
        href={href}
        {...warm}
        className="group/row grid min-h-[86px] cursor-default grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-6 gap-y-1 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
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

function GoalGroup({ title, goals, team }: { title?: string; goals: TeamGoal[]; team?: boolean }) {
  return goals.length ? <Panel title={title}>{goals.map((goal) => <GoalRow key={goal.id} goal={goal} team={team} />)}</Panel> : null;
}

function Panel({ title, children }: { title?: string; children: React.ReactNode }) {
  const id = React.useId();
  return (
    <section aria-labelledby={title ? id : undefined}>
      {title ? <h2 id={id} className="mb-3 text-sm font-medium text-muted-foreground">{title}</h2> : null}
      <ul className="divide-y divide-divider-subtle overflow-hidden rounded-xl border border-border bg-card dark:divide-border">
        {children}
      </ul>
    </section>
  );
}

const ROW = "grid cursor-default items-center gap-x-6 px-5 py-3 text-sm @min-[640px]/pane:min-h-[71px] @max-[640px]/pane:gap-x-4 @max-[640px]/pane:px-4 @max-[640px]/pane:py-4";
/** What has waited longer than a day stands out from the grey around it. */
const LONG = "font-medium text-foreground";

/** `team`: every row names its owner, how long it has waited and what it used. */
function GoalRow({ goal, team = false }: { goal: TeamGoal; team?: boolean }) {
  const when = useGoalWhen();
  const href = `/goals/${goal.id}`;
  const warm = useWarmLink(href);
  const ended = goalEnded(goal);
  const about = [(team || (!goal.mine && goal.takeOver !== "returned")) && goal.owner.name, plain(goal.progress ?? "")].filter(Boolean).join(" · ");
  return (
    <li className={GOAL_NOW[goal.state]}>
      <Link
        href={href}
        {...warm}
        className={cn(ROW, "grid-cols-[minmax(0,1fr)_160px_176px] transition-colors duration-150 hover:bg-row-hover active:bg-accent focus-visible:rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @max-[640px]/pane:grid-cols-[minmax(0,1fr)_auto] @max-[640px]/pane:gap-y-2")}
      >
        <span className="min-w-0 @max-[640px]/pane:col-span-2">
          <strong className={cn("block font-medium break-words", ended && "text-muted-foreground")}>{goal.title}</strong>
          {about ? <span className="mt-0.5 line-clamp-2 text-2sm break-words text-muted-foreground">{about}</span> : null}
        </span>
        <GoalTrack done={Array.from({ length: goal.steps.total }, (_, index) => index < goal.steps.done)} />
        <span className="text-right text-2sm text-muted-foreground tabular-nums">
          <span className={cn(team && waitsLong(goal) && LONG)}>{when(goal, team)}</span>
          <Used credits={goal.creditsUsed} />
        </span>
      </Link>
    </li>
  );
}

function Used({ credits }: { credits?: number }) {
  const { t } = useLocale();
  const format = useCredits();
  return credits === undefined ? null : <span className="block">{format(credits)} {t("goalsCreditsUnit")}</span>;
}

/** One person's private goals. There is nothing to open. */
function PrivateRow({ person }: { person: PrivateGoals }) {
  const { t } = useLocale();
  return (
    <li className={cn(ROW, "grid-cols-[minmax(0,1fr)_auto]")}>
      <span className="min-w-0">
        <strong className="block font-medium break-words">{person.name}</strong>
        <span className="mt-0.5 block text-2sm text-muted-foreground tabular-nums">
          {t("goalsOpen", { count: person.open })}
          {person.waitingLong ? <> · <span className={LONG}>{t("goalsLong", { count: person.waitingLong })}</span></> : null}
        </span>
      </span>
      <span className="text-right text-2sm text-muted-foreground tabular-nums"><Used credits={person.creditsUsed} /></span>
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
