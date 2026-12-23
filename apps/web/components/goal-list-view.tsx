"use client";

import Link from "next/link";
import { Check, Copy, ExternalLink } from "lucide-react";
import { cn } from "cn";

import { PageHeader, PageLoadError } from "@/components/page-header";
import { MetaDot, useReminderCopy } from "@/components/reminder-parts";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { errorCopyKey } from "@/lib/error-copy";
import type { GoalState, GoalSummary } from "@/lib/goals";
import type { TranslationKey } from "@/lib/i18n";
import { loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { useCopy } from "@/lib/use-copy";

const STATE: Record<GoalState, { key: TranslationKey; variant: "info" | "warning" | "secondary" | "success" }> = {
  active: { key: "goalsActive", variant: "info" },
  waiting: { key: "goalsWaiting", variant: "warning" },
  paused: { key: "goalsPaused", variant: "secondary" },
  done: { key: "goalsDone", variant: "success" },
  stopped: { key: "goalsStopped", variant: "secondary" },
};

export function GoalBadge({ state }: { state: GoalState }) {
  const { t } = useReminderCopy();
  return <Badge variant={STATE[state].variant}>{t(STATE[state].key)}</Badge>;
}

export function SlackLink({ href, label, variant }: { href: string; label: TranslationKey; variant?: "outline" }) {
  const { t } = useReminderCopy();
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant }), "self-start sm:self-auto")}>
      <ExternalLink aria-hidden strokeWidth={1.7} />
      {t(label)}
    </a>
  );
}

/** When Waka checks next or when the goal ended, and where it reports. */
export function GoalMeta({ goal, next = true }: { goal: GoalSummary; next?: boolean }) {
  const { t, formatAt } = useReminderCopy();
  const timeZone = useMemberTimeZone();
  const time = goal.endedAt
    ? t(goal.state === "done" ? "goalsDoneOn" : "goalsStoppedOn", { time: formatAt(goal.endedAt, timeZone) })
    : next && goal.nextCheckAt ? t("goalsNextCheck", { time: formatAt(goal.nextCheckAt, timeZone) }) : null;
  return (
    <>
      {time ? <><span className="tabular-nums">{time}</span> <MetaDot /> </> : null}
      {goal.direct ? t("goalsDirect") : goal.channelName ? `#${goal.channelName}` : "Slack"}
    </>
  );
}

function GoalRow({ goal }: { goal: GoalSummary }) {
  const href = `/goals/${goal.id}`;
  const warm = useWarmLink(href);
  return (
    <li>
      <Link
        href={href}
        className="flex min-h-[72px] flex-col justify-center gap-1 px-4 py-3 transition-colors hover:bg-row-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
        {...warm}
      >
        <span className="flex items-start justify-between gap-4">
          <span className="min-w-0 text-sm font-medium break-words text-foreground">{goal.title}</span>
          <GoalBadge state={goal.state} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 text-2sm text-muted-foreground sm:flex-row sm:gap-1">
          {goal.progress ? (
            <>
              <span className="min-w-0 truncate">{goal.progress}</span>
              <span className="hidden sm:inline"><MetaDot /></span>
            </>
          ) : null}
          <span className="truncate sm:max-w-3/5 sm:shrink-0"><GoalMeta goal={goal} /></span>
        </span>
      </Link>
    </li>
  );
}

function GoalsEmpty() {
  const { t } = useReminderCopy();
  const { copied, copy } = useCopy();
  return (
    <div className="flex flex-col items-center gap-5 rounded-xl border border-border bg-card px-4 py-12 text-center">
      <p className="max-w-md text-sm text-foreground">{t("goalsEmpty")}</p>
      <div className="flex w-full max-w-lg items-center gap-3 rounded-lg border border-border bg-muted py-2 pr-2 pl-4 text-left">
        <p className="min-w-0 flex-1 text-sm break-words text-foreground">{t("goalsExample")}</p>
        <Button variant="outline" size="sm" onClick={() => void copy(t("goalsExample"), "example")}>
          {copied ? <Check /> : <Copy />}
          <span aria-live="polite">{t(copied ? "chatCopied" : "chatCopyReply")}</span>
        </Button>
      </div>
    </div>
  );
}

/** The member's own Slack goals. They start, and are answered, in Slack. */
export function GoalListView() {
  const { t } = useReminderCopy();
  const { orgId } = useWorkbenchOrg();
  // Coming back from Slack shows what changed there.
  const { data, error, reload } = useOrgResource(orgId ? orgResources.goals(orgId) : null, { revalidateOnFocus: true });
  const page = data as { goals: GoalSummary[]; slackUrl: string | null } | undefined;
  return (
    <div className="min-w-0 space-y-8" aria-busy={!page && !error}>
      <PageHeader
        title={t("navGoals")}
        actions={page ? page.slackUrl ? (
          <SlackLink href={page.slackUrl} label="goalsOpenSlack" variant="outline" />
        ) : null : error ? null : <Skeleton className="h-9 w-32" />}
      />
      {page ? page.goals.length ? (
        <ul className="divide-y divide-divider-subtle overflow-hidden rounded-xl border border-border bg-card dark:divide-border">
          {page.goals.map((goal) => <GoalRow key={goal.id} goal={goal} />)}
        </ul>
      ) : <GoalsEmpty /> : error ? (
        <PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(error))) })} onRetry={() => void reload()} />
      ) : (
        <div className="divide-y divide-divider-subtle rounded-xl border border-border bg-card dark:divide-border">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex h-[72px] flex-col justify-center gap-2 px-4">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
