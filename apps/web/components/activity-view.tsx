"use client";

import * as React from "react";
import Link from "next/link";
import { CalendarDays, ExternalLink, MessageCircle } from "lucide-react";
import { toast } from "sonner";

import { ChannelLogo } from "@/components/brand-icons";
import { CHANNEL_NAMES } from "@/components/channel-card";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { MetaDot, runStatusKey, useReminderCopy } from "@/components/reminder-parts";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WakaMark } from "@/components/waka-mark";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useActivity } from "@/hooks/use-activity";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { activityCount, type Activity, type ActivityApproval, type ActivityChannel, type ActivityGoal, type ActivityRun } from "@/lib/activity";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { dismissActivityRun } from "@/lib/api/real-client";
import { plainReasonKey } from "@/lib/channel-view";
import { errorCopyKey } from "@/lib/error-copy";
import { loadErrorText } from "@/lib/org-data";
import { runPath } from "@/lib/run-link";

const opened = (item: "approval" | "goal" | "run") => () => trackProductEvent("waka_activity_action", { action: "open", item });

const appName = (channel: Exclude<ActivityChannel, "web">) => channel === "teams" ? "Teams" : CHANNEL_NAMES[channel];

/** "20 minutes ago" in the reader's language. */
function ago(at: string, locale: string, now = Date.now()) {
  const minutes = Math.min(0, Math.round((Date.parse(at) - now) / 60_000));
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (!minutes) return format.format(0, "second");
  if (minutes > -60) return format.format(minutes, "minute");
  if (minutes > -24 * 60) return format.format(Math.round(minutes / 60), "hour");
  return format.format(Math.round(minutes / (24 * 60)), "day");
}

/** The time alone for a run of today, else its date. */
function useRunTime() {
  const { locale, formatAt } = useReminderCopy();
  const zone = useMemberTimeZone();
  return (at: string) => {
    const day = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(value);
    if (day(new Date(at)) !== day(new Date())) return formatAt(at, zone);
    const time = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" }).format(new Date(at));
    return `${new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "day")} ${time}`;
  };
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const id = React.useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-3 text-lg/6 font-semibold text-foreground">{title}</h2>
      <ul className="divide-y divide-divider-subtle rounded-xl border border-border bg-card dark:divide-border">{children}</ul>
    </section>
  );
}

/** One item: its icon, text and actions. The actions go below the text on a phone. */
function Row({ icon, title, badge, meta, actions, children }: {
  icon: React.ReactNode; title: string; badge?: React.ReactNode; meta: React.ReactNode[]; actions?: React.ReactNode; children?: React.ReactNode;
}) {
  const parts = meta.filter(Boolean);
  return (
    <li className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-5">
      <div className={children ? "flex min-w-0 flex-1 items-start gap-3" : "flex min-w-0 flex-1 items-start gap-3 sm:items-center"}>
        {icon}
        <div className="min-w-0 flex-1">
          <p className="text-sm/5 font-semibold break-words text-foreground">{title}{badge ? <> {badge}</> : null}</p>
          <p className="mt-0.5 text-2sm/5 break-words text-muted-foreground">
            {parts.map((part, index) => <React.Fragment key={index}>{index ? <> <MetaDot /> </> : null}{index === parts.length - 1 ? <span className="whitespace-nowrap">{part}</span> : part}</React.Fragment>)}
          </p>
          {children}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 gap-2 max-sm:flex-row-reverse max-sm:justify-end max-sm:ml-10 max-sm:pl-3">{actions}</div> : null}
    </li>
  );
}

function Tile({ children }: { children: React.ReactNode }) {
  return <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-card text-sidebar-foreground">{children}</span>;
}

const action = (variant: "outline" | "ghost" = "outline") => `${buttonVariants({ variant })} max-sm:h-10`;

function PageLink({ href, label, title, item }: { href: string; label: string; title: string; item: "approval" | "goal" | "run" }) {
  const warm = useWarmLink(href);
  return <Link href={href} aria-label={`${label}: ${title}`} className={action()} onClick={opened(item)} {...warm}>{label}</Link>;
}

function ApprovalRow({ item }: { item: ActivityApproval }) {
  const { t, locale } = useReminderCopy();
  const time = ago(item.at, locale);
  if (item.channel === "web") {
    return (
      <Row icon={<Tile><MessageCircle className="size-[18px]" strokeWidth={1.7} /></Tile>} title={item.title} meta={[t("activityWebChat"), time]}
        actions={<PageLink href={item.url ?? "/chat"} label={t(item.url?.startsWith("/goals/") ? "activityViewGoal" : "activityOpenChat")} title={item.title} item="approval" />} />
    );
  }
  const label = t("activityOpenIn", { app: appName(item.channel) });
  return (
    <Row
      icon={<Tile><ChannelLogo id={item.channel} className="size-5" /></Tile>}
      title={item.title}
      meta={[appName(item.channel), item.room ? `#${item.room}` : null, time]}
      actions={item.url ? (
        <a href={item.url} target="_blank" rel="noreferrer" aria-label={`${label}: ${item.title}`} className={action()} onClick={opened("approval")}>
          {label}
          <ExternalLink aria-hidden strokeWidth={1.7} />
        </a>
      ) : null}
    />
  );
}

function GoalRow({ item }: { item: ActivityGoal }) {
  const { t } = useReminderCopy();
  return (
    <Row
      icon={<WakaMark className="size-10 shrink-0" />}
      title={item.title}
      meta={item.app === "web" ? [t("activityWebChat")] : ["Slack", item.direct ? t("goalsDirect") : item.room ? `#${item.room}` : null]}
      actions={<PageLink href={`/goals/${item.id}`} label={t("activityViewGoal")} title={item.title} item="goal" />}
    >
      <p className="mt-2 w-fit max-w-full rounded-2xl rounded-tl-sm bg-muted px-4 py-2 text-md font-medium break-words whitespace-pre-line text-foreground">
        {item.question}
      </p>
    </Row>
  );
}

function RunRow({ item, onDismiss }: { item: ActivityRun; onDismiss: (item: ActivityRun) => Promise<void> }) {
  const { t } = useReminderCopy();
  const runTime = useRunTime();
  const [busy, setBusy] = React.useState(false);
  const key = item.reason ? plainReasonKey(item.reason) : null;
  const reason = key === "remindersReasonApprovalRequired" ? t("activityNeedsApproval") : key && key !== "remindersReasonGeneric" ? t(key) : null;
  const label = item.taskOutcome === "partial" ? "remindersTaskPartial" : item.taskOutcome === "blocked" || key === "remindersReasonApprovalRequired" ? "remindersTaskBlocked" : runStatusKey(item.status);
  return (
    <Row
      icon={<Tile><CalendarDays className="size-[18px]" strokeWidth={1.7} /></Tile>}
      title={item.title}
      badge={<Badge variant="warning" className="ml-1 align-text-bottom">{t(label)}</Badge>}
      meta={[reason?.replace(/[.。]$/, ""), runTime(item.at)]}
      actions={
        <>
          <Button variant="ghost" className="text-muted-foreground max-sm:h-10" disabled={busy} aria-label={`${t("activityDismiss")}: ${item.title}`}
            onClick={() => { setBusy(true); void onDismiss(item).finally(() => setBusy(false)); }}>
            {t("activityDismiss")}
          </Button>
          <PageLink href={runPath(item.taskId, item.id)} label={t("activityViewRun")} title={item.title} item="run" />
        </>
      }
    />
  );
}

function Empty() {
  const { t } = useReminderCopy();
  return (
    <div className="flex flex-col items-center py-20 text-center">
      <svg aria-hidden width="240" height="160" viewBox="0 0 240 160">
        <g transform="rotate(-8 120 80)"><rect x="42" y="38" width="156" height="60" rx="12" className="fill-muted stroke-border" /></g>
        <g transform="rotate(5 120 80)">
          <rect x="42" y="46" width="156" height="64" rx="12" className="fill-card stroke-border" />
          <rect x="56" y="62" width="32" height="32" rx="8" className="fill-muted" />
          <rect x="100" y="68" width="76" height="6" rx="3" className="fill-border" />
          <rect x="100" y="82" width="48" height="6" rx="3" className="fill-muted" />
        </g>
        <circle cx="120" cy="116" r="32" className="fill-background" />
        <WakaMark x="92" y="88" width="56" height="56" />
        <circle cx="143" cy="136" r="12" className="fill-background" />
        <circle cx="143" cy="136" r="10" className="fill-success-dot" />
        <path d="m138.5 136.2 3 3 6-6.2" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <h2 className="mt-6 text-lg/6 font-semibold text-foreground">{t("activityEmpty")}</h2>
      <p className="mt-1 text-sm/[22px] text-muted-foreground">{t("activityEmptyDesc")}</p>
    </div>
  );
}

function Lists({ data, onDismiss }: { data: Activity; onDismiss: (item: ActivityRun) => Promise<void> }) {
  const { t } = useReminderCopy();
  return (
    <>
      {data.approvals.length ? <Section title={t("activityApprovals")}>{data.approvals.map((item) => <ApprovalRow key={item.id} item={item} />)}</Section> : null}
      {data.goals.length ? <Section title={t("activityGoals")}>{data.goals.map((item) => <GoalRow key={item.id} item={item} />)}</Section> : null}
      {data.runs.length ? <Section title={t("activityRuns")}>{data.runs.map((item) => <RunRow key={item.id} item={item} onDismiss={onDismiss} />)}</Section> : null}
    </>
  );
}

/** What waits for the member. The page links to where each item is handled and approves nothing itself. */
export function ActivityView() {
  const { t } = useReminderCopy();
  const { orgId } = useWorkbenchOrg();
  const { data, error, reload } = useActivity();
  const loaded = data !== undefined;

  const visit = React.useEffectEvent(() => trackProductEvent("waka_activity_opened", {
    approval_count: data!.approvals.length, goal_count: data!.goals.length, run_count: data!.runs.length,
  }));
  React.useEffect(() => { if (loaded) visit(); }, [loaded]);

  async function change(item: ActivityRun, dismissed: boolean) {
    const res = await dismissActivityRun(orgId!, item.id, dismissed);
    if (res.status !== 200) {
      toast.error(t("syncError", { error: t(errorCopyKey(typeof res.body.error === "string" ? res.body.error : `HTTP ${res.status}`)) }));
      return;
    }
    trackProductEvent("waka_activity_action", { action: dismissed ? "dismiss" : "undo", item: "run" });
    await reload();
    if (dismissed) {
      toast(t("activityDismissed", { title: item.title }), {
        position: "bottom-right", action: { label: t("skillsUndo"), onClick: () => void change(item, false) },
      });
    }
  }

  return (
    <div className="min-w-0 space-y-8" aria-busy={!data && !error}>
      <PageHeader title={t("navActivity")} description={!data || activityCount(data) ? t("activityDesc") : undefined} />
      {data ? activityCount(data) ? <Lists data={data} onDismiss={(item) => change(item, true)} /> : <Empty /> : error ? (
        <PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(error))) })} onRetry={() => void reload()} />
      ) : (
        <div className="divide-y divide-divider-subtle rounded-xl border border-border bg-card dark:divide-border">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-3 p-5">
              <Skeleton className="size-10 rounded-lg" />
              <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-1/2" /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
