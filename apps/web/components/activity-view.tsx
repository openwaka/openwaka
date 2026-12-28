"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Ban, CalendarDays, Check, CheckCheck, ChevronRight, CircleCheck, Clock, FileText, LoaderCircle, MessageCircle, Reply, RotateCw, Target, Undo2, X, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { ChannelLogo } from "@/components/brand-icons";
import { CHANNEL_NAMES } from "@/components/channel-card";
import { useNow } from "@/components/goal-parts";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { MetaDot, runStatusKey } from "@/components/reminder-parts";
import { RevealMore } from "@/components/reveal-more";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useActivity, useActivityHistory, useActivityRequests, type HistoryStatus } from "@/hooks/use-activity";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useTabParam } from "@/hooks/use-tab-param";
import { ACTIVITY_SOURCES, type ActivityFeed, type ActivityItem, type ActivityOutcome, type ActivityRequests, type ActivitySource, type ReceivedDocRequest, type SentDocRequest } from "@/lib/activity";
import { applyChange, byDay, byWait, filterSources, handledItems, placeItem, tryChange, type ActivityState } from "@/lib/activity-feed";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { changeActivity, sendDocRequestAnswer } from "@/lib/api/real-client";
import { plainReasonKey } from "@/lib/channel-view";
import { DOC_ACCESS_COPY, docAccessText, settlesDocRequest, type DocRequestAnswer } from "@/lib/doc-access-copy";
import { docReaderPath } from "@/lib/doc-path";
import { errorCopyKey } from "@/lib/error-copy";
import { clock, daysBetween, waited } from "@/lib/goal-days";
import { useLocale, type Locale, type TranslationKey } from "@/lib/i18n";
import { localeTag } from "@/lib/locale";
import { loadErrorText } from "@/lib/org-data";

type Translate = ReturnType<typeof useLocale>["t"];
type RowChange = "dismiss" | "remove";
type RowProps = { item: ActivityItem; now: number; timeZone: string; onOpen: (item: ActivityItem) => void; onChange: (item: ActivityItem, change: RowChange) => void };

const ANALYTICS_ITEM = { approval: "approval", question: "goal", run: "run" } as const;

const OUTCOMES: Record<ActivityOutcome, { icon: LucideIcon; key: TranslationKey }> = {
  approved: { icon: Check, key: "activityApproved" },
  denied: { icon: X, key: "activityDenied" },
  answered: { icon: Reply, key: "activityAnswered" },
  expired: { icon: Clock, key: "activityExpired" },
  withdrawn: { icon: Undo2, key: "activityWithdrawn" },
  dismissed: { icon: Ban, key: "activityWasDismissed" },
  done: { icon: CheckCheck, key: "remindersRunStatusCompleted" },
};

function sourceName(source: ActivitySource, t: Translate) {
  if (source === "goal") return t("navGoals");
  if (source === "task") return t("navReminders");
  if (source === "web") return "DMs";
  return source === "teams" ? "Teams" : CHANNEL_NAMES[source];
}

function SourceIcon({ source, className }: { source: ActivitySource; className?: string }) {
  if (source !== "web" && source !== "goal" && source !== "task") return <ChannelLogo id={source} className={className} />;
  const Icon = source === "web" ? MessageCircle : source === "goal" ? Target : CalendarDays;
  return <Icon aria-hidden strokeWidth={1.7} className={className} />;
}

/** "Slack #sales", or the name of the app alone. */
function placeOf({ source, room }: ActivityItem, t: Translate) {
  const name = sourceName(source, t);
  return room ? `${name} ${source === "slack" ? "#" : ""}${room}` : name;
}

/** Why a run needs a look, null when it went well. */
function runProblem(run: ActivityItem["run"], t: Translate) {
  if (!run) return null;
  const reason = run.reason ? plainReasonKey(run.reason) : "remindersReasonGeneric", approval = reason === "remindersReasonApprovalRequired";
  if (!approval && (!run.taskOutcome || run.taskOutcome === "completed") && (run.status === "delivered" || run.status === "completed")) return null;
  const status = t(run.taskOutcome === "partial" ? "remindersTaskPartial" : run.taskOutcome === "blocked" ? "remindersTaskBlocked" : runStatusKey(run.status));
  if (approval && run.taskOutcome !== "partial") return { status: t("activityNeedsApproval"), reason: t("activityStopped"), text: t("activityStopped") };
  const why = approval ? t("activityNeedsApproval") : reason === "remindersReasonGeneric" ? null : t(reason).replace(/[.。]$/, "");
  return { status, reason: why, text: why ? t("activityRunProblem", { status, reason: why }) : status };
}

/** A question leads while it can be answered. Later the goal's title does, with the question behind it. */
const leadsWithQuestion = (item: ActivityItem) => item.kind === "question" && Boolean(item.question) && (!item.outcome || item.outcome === "dismissed");

const titleOf = (item: ActivityItem) => leadsWithQuestion(item) ? item.question! : item.title;

function handledDetail(item: ActivityItem, t: Translate) {
  if (item.kind === "question") return leadsWithQuestion(item) ? item.title : item.question && t("activityAsked", { question: item.question });
  if (item.kind === "approval") return item.outcome === "expired" ? t("activityNobodyAnswered") : placeOf(item, t);
  return runProblem(item.run, t)?.text ?? (item.run?.sentTo ? t("activitySentTo", { place: item.run.sentTo }) : item.direct ? t("activitySentDirect") : null);
}

/** "Today", "Yesterday" or the date with its weekday. */
function dayTitle(at: string, now: number, timeZone: string, locale: Locale) {
  const tag = localeTag(locale), days = daysBetween(now, at, timeZone);
  if (days === 0 || days === -1) {
    const text = new Intl.RelativeTimeFormat(tag, { numeric: "auto" }).format(days, "day");
    return text.charAt(0).toLocaleUpperCase(tag) + text.slice(1);
  }
  const year = (value: number | string) => new Intl.DateTimeFormat("en", { timeZone, year: "numeric" }).format(new Date(value));
  const text = new Intl.DateTimeFormat(tag, { timeZone, month: "long", day: "numeric", weekday: "short", year: year(at) === year(now) ? undefined : "numeric" }).format(new Date(at));
  return locale === "zh" ? text.replace(/(\d+)([年月日])/g, "$1 $2 ").trim() : text;
}

/** The title, and the link that covers the whole row. The row's button lies above it. */
function RowTitle({ item, className, onOpen }: { item: ActivityItem; className: string; onOpen: (item: ActivityItem) => void }) {
  const { t } = useLocale();
  const warm = useWarmLink(item.href ?? "");
  const title = titleOf(item);
  if (!item.href && !item.url) return <span className={className}>{title}</span>;
  const props = {
    className: cn(className, "outline-hidden after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid"),
    title: item.kind === "question" ? t("activityViewGoal") : item.kind === "run" ? t("activityViewRun") : t("activityOpen", { place: placeOf(item, t) }),
    onClick: () => onOpen(item),
    // The middle button opens a new tab without a click event.
    onAuxClick: (event: React.MouseEvent) => { if (event.button === 1) onOpen(item); },
  };
  if (item.href) return <Link href={item.href} {...props} {...warm}>{title}</Link>;
  return <a href={item.url!} target="_blank" rel="noreferrer" {...props}>{title}</a>;
}

function RowArrow({ item, className }: { item: ActivityItem; className?: string }) {
  if (!item.href && !item.url) return <span className={cn("w-4", className)} />;
  const Icon = item.href ? ChevronRight : ArrowUpRight;
  return <Icon aria-hidden className={cn("size-4 shrink-0 transition-[translate,color] group-hover/row:text-foreground motion-reduce:transition-none sm:group-hover/row:translate-x-0.5 sm:motion-reduce:group-hover/row:translate-x-0", className)} />;
}

function UnreadDot({ label, className }: { label: string; className?: string }) {
  return <span role="img" aria-label={label} className={cn("size-2 shrink-0 rounded-full bg-primary", className)} />;
}

/** Shows on hover and on keyboard focus in the row, and always where there is no hover. */
function RowButton({ item, change, className, onChange }: { item: ActivityItem; change: RowChange; className?: string; onChange: RowProps["onChange"] }) {
  const { t } = useLocale();
  const label = t(change === "dismiss" ? "activityDismiss" : "membersRemove");
  return (
    <button
      type="button"
      aria-label={`${label}: ${titleOf(item)}`}
      onClick={(event) => {
        // The next row moves under the pointer, so the second click of a double click would hit that one.
        if (event.detail > 1) return;
        const row = event.currentTarget.closest("li");
        // The row leaves with the button. From the keyboard, go on at its neighbor.
        if (event.detail === 0) (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>("a, button")?.focus();
        onChange(item, change);
      }}
      className={cn("relative rounded-md text-2sm font-medium whitespace-nowrap text-count-foreground transition-[opacity,background-color] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid motion-reduce:transition-none",
        "sm:h-7 sm:px-2 sm:hover:bg-count sm:[@media(hover:hover)]:opacity-0 sm:group-hover/row:opacity-100 sm:group-has-focus-visible/row:opacity-100", className)}
    >
      {label}
    </button>
  );
}

const rowClass = (item: ActivityItem) => cn("group/row relative grid rounded-md text-muted-foreground transition-colors", (item.href || item.url) && "hover:bg-muted");

function WaitingRow({ item, now, timeZone, onOpen, onChange }: RowProps) {
  const { t, locale } = useLocale();
  const problem = runProblem(item.run, t);
  const [lead, sub] = item.kind === "approval" ? [t("activityNeedsApproval"), placeOf(item, t)]
    : item.kind === "question" ? [t("activityNeedsAnswer"), leadsWithQuestion(item) ? item.title : null]
    : [problem?.status ?? t("activityNeedsLook"), problem?.reason];
  const at = item.at && (item.kind === "run" && daysBetween(item.at, now, timeZone) === 0 ? clock(item.at, timeZone) : waited(item.at, now, locale));
  return (
    <li className={cn(rowClass(item), "grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-2 p-3 sm:grid-cols-[1.25rem_minmax(0,1fr)_auto_0.5rem_auto_1rem] sm:gap-x-3")}>
      <SourceIcon source={item.source} className="mt-px size-5" />
      <RowTitle item={item} onOpen={onOpen} className="min-w-0 text-md/[22px] font-semibold break-words text-foreground sm:truncate" />
      {/* On a phone the time stands beside the title and the button beside the second line. */}
      <div className="flex h-[22px] items-center justify-end gap-1 sm:contents">
        <span className={cn("text-right text-2sm whitespace-nowrap tabular-nums sm:col-start-5 sm:row-span-2 sm:row-start-1 sm:self-center", locale === "zh" ? "sm:min-w-12" : "sm:min-w-20")}>{at}</span>
        <RowArrow item={item} className="sm:col-start-6 sm:row-span-2 sm:row-start-1 sm:self-center" />
      </div>
      <p className="col-start-2 mt-0.5 truncate text-2sm">
        <span className="font-medium text-foreground">{lead}</span>{sub ? <> <MetaDot /> {sub}</> : null}
      </p>
      <div className="mt-0.5 flex h-5 items-center justify-end gap-1 sm:contents">
        {item.unread ? <UnreadDot label={t("activityUnread")} className="sm:col-start-4 sm:row-span-2 sm:row-start-1 sm:self-center" /> : null}
        <RowButton item={item} change="dismiss" onChange={onChange}
          className="max-sm:-my-3 max-sm:-mr-3 max-sm:flex max-sm:h-11 max-sm:min-w-11 max-sm:items-end max-sm:justify-end max-sm:px-3 max-sm:pb-3 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:self-center" />
      </div>
    </li>
  );
}

function HandledRow({ item, now, timeZone, onOpen, onChange }: RowProps) {
  const { t, locale } = useLocale();
  const detail = handledDetail(item, t);
  // A run can be over without having gone well. "Completed" would be wrong then.
  const outcome = item.outcome === "done" && runProblem(item.run, t) ? { icon: X, key: "activityUnfinished" as const } : OUTCOMES[item.outcome ?? "done"];
  const at = item.at && (now - Date.parse(item.at) < 60_000 ? t("activityNow") : clock(item.at, timeZone));
  return (
    <li className={cn(rowClass(item), "grid-cols-[1.5rem_auto_minmax(0,1fr)_auto] gap-x-1 px-3 py-2 sm:grid-cols-[1.25rem_minmax(0,auto)_minmax(0,1fr)_auto_0.5rem_auto_auto_1rem] sm:items-center sm:gap-x-3")}>
      <SourceIcon source={item.source} className="mt-px size-5 sm:m-0" />
      <RowTitle item={item} onOpen={onOpen} className={cn("col-span-2 min-w-0 text-sm/[22px] break-words sm:col-span-1 sm:truncate", item.unread && "font-medium text-foreground")} />
      <span className="min-w-12 pl-1 text-right text-2sm/[22px] whitespace-nowrap tabular-nums sm:col-start-7 sm:row-start-1 sm:p-0">{at}</span>
      {/* On a phone the outcome leads the second line, with the detail behind it. */}
      <span className={cn("col-start-2 mt-0.5 flex items-center gap-1 text-2sm whitespace-nowrap sm:col-start-6 sm:row-start-1 sm:mt-0 sm:gap-1.5 sm:font-medium", locale === "zh" ? "sm:w-17" : "sm:w-30")}>
        <outcome.icon aria-hidden className="size-3.5 shrink-0 sm:size-4" />
        {t(outcome.key)}
      </span>
      <span className="col-start-3 mt-0.5 truncate text-2sm sm:row-start-1 sm:mt-0">{detail ? <><span className="sm:hidden"><MetaDot /> </span>{detail}</> : null}</span>
      <div className="col-start-4 mt-0.5 flex items-center justify-end gap-2 sm:contents">
        {item.unread ? <UnreadDot label={t(item.kind === "run" ? "activityNewResult" : "activityUnread")} className="sm:col-start-5 sm:row-start-1" /> : null}
        <RowArrow item={item} className="sm:col-start-8 sm:row-start-1" />
      </div>
      <RowButton item={item} change="remove" onChange={onChange} className="hidden sm:-my-1 sm:col-start-4 sm:row-start-1 sm:block" />
    </li>
  );
}

function Filters({ feed, source, onSource }: { feed: ActivityFeed; source: ActivitySource | null; onSource: (source: ActivitySource | null) => void }) {
  const { t } = useLocale();
  return (
    // One line that scrolls sideways on a phone. The first label stands under the page title.
    <div role="group" aria-label={t("activityFilter")} className="-mx-4 mt-2 flex gap-0.5 overflow-x-auto px-1.5 py-1 [scrollbar-width:none] sm:mx-0 sm:mt-3 sm:-ml-2 sm:flex-wrap sm:gap-1 sm:overflow-visible sm:px-0">
      {[null, ...filterSources(feed, source)].map((each) => {
        const name = each ? sourceName(each, t) : t("all"), selected = each === source;
        const count = each ? feed.waiting.filter((item) => item.source === each).length : feed.waiting.length;
        const label = count ? t("activityFilterCount", { source: name, count }) : name;
        return (
          <button key={each ?? "all"} type="button" aria-pressed={selected} aria-label={label} title={label} onClick={() => onSource(each)}
            className={cn("inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid sm:h-8",
              selected ? "bg-sidebar-accent font-semibold text-foreground" : "font-medium text-muted-foreground hover:bg-accent")}>
            {name}
            {count ? <span className="text-2sm font-normal text-muted-foreground tabular-nums">{count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function RequestsNotice({ count, onOpenRequests }: { count: number; onOpenRequests: () => void }) {
  const { t } = useLocale();
  if (!count) return null;
  return (
    <div className="mt-4 flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground">{t("activityRequestsWaiting", { count })}</p>
      </div>
      <Button variant="outline" className="self-start max-sm:h-11 sm:self-center" onClick={onOpenRequests}>{t("activityViewRequests")}</Button>
    </div>
  );
}

function NothingWaits({ source, others, openRequests = 0, onShowAll, onOpenRequests }: {
  source: ActivitySource | null;
  others: number;
  openRequests?: number;
  onShowAll: () => void;
  onOpenRequests?: () => void;
}) {
  const { t, locale } = useLocale();
  const name = source ? sourceName(source, t) : "";
  const showRequestsHint = !others && openRequests > 0 && Boolean(onOpenRequests);
  return (
    <div className="flex gap-2 rounded-xl border border-dashed border-input bg-card p-4 text-muted-foreground sm:items-center sm:gap-3">
      <CircleCheck aria-hidden strokeWidth={1.7} className="mt-px size-5 shrink-0 self-start" />
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-md/[22px] font-medium text-foreground">
            {source ? t("activityNoneWaitingIn", { source: locale === "zh" && /[a-z]$/i.test(name) ? `${name} ` : name }) : t("activityNoneWaiting")}
          </p>
          <p className="mt-0.5 text-2sm">
            {others
              ? t("activityOthersWaiting", { count: others })
              : showRequestsHint
                ? t("activityRequestsWaiting", { count: openRequests })
                : t("activityNoneWaitingDesc")}
          </p>
        </div>
        {others ? <Button variant="outline" className="self-start max-sm:h-11 sm:self-center" onClick={onShowAll}>{t("activityShowAll")}</Button>
          : showRequestsHint ? <Button variant="outline" className="self-start max-sm:h-11 sm:self-center" onClick={onOpenRequests}>{t("activityViewRequests")}</Button>
          : null}
      </div>
    </div>
  );
}

/** For a member who never had an item: what will come here. */
function FirstVisit({ openRequests = 0, onOpenRequests }: { openRequests?: number; onOpenRequests?: () => void }) {
  const { t } = useLocale();
  const id = React.useId();
  const kinds = [
    ["web", t("activityEmptyApprovals"), t("activityEmptyApprovalsDesc")],
    ["goal", t("activityEmptyGoals"), t("activityEmptyGoalsDesc")],
    ["task", t("navReminders"), t("activityEmptyRunsDesc")],
  ] as const;
  return (
    <section aria-labelledby={id} className="mt-4 max-w-[640px] text-muted-foreground sm:mt-8">
      {openRequests > 0 && onOpenRequests ? <div className="mb-6"><RequestsNotice count={openRequests} onOpenRequests={onOpenRequests} /></div> : null}
      <h2 id={id} className="text-lg/6 font-semibold text-foreground">{t("activityEmpty")}</h2>
      <p className="mt-1 mb-4 text-sm/[22px]">{t("activityEmptyDesc")}</p>
      <ul className="divide-y divide-divider-subtle rounded-xl border border-dashed border-input bg-card">
        {kinds.map(([source, title, text]) => (
          <li key={source} className="flex items-start gap-3 p-4 sm:p-5">
            <span className="grid size-10 shrink-0 place-items-center rounded-md border border-border text-count-foreground"><SourceIcon source={source} className="size-[18px]" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-sm/5 font-semibold text-foreground">{title}</p>
              <p className="mt-0.5 text-2sm">{text}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-2sm">{t("activityEmptyNote")}</p>
    </section>
  );
}

/** Below the history: loads the next page near the end of the screen, or by its button. */
function HistoryEnd({ status, error, pages, onMore, onRetry }: { status: HistoryStatus; error?: Error; pages: number; onMore: () => void; onRetry: () => void }) {
  const { t } = useLocale();
  return (
    <div role="status" className="mt-4 flex min-h-11 flex-wrap items-center justify-center gap-2 text-center text-2sm text-muted-foreground">
      {status === "loading" ? <><LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />{t("activityLoading")}</> : null}
      {status === "end" ? t("activityEnd") : null}
      {status === "more" ? <><RevealMore key={pages} onReveal={onMore} /><Button variant="ghost" className="max-sm:h-11" onClick={onMore}>{t("activityLoadMore")}</Button></> : null}
      {status === "error" ? (
        <>
          {t("syncError", { error: t(errorCopyKey(error ? loadErrorText(error) : "")) })}
          <Button variant="outline" size="sm" className="max-sm:h-11" onClick={onRetry}><RotateCw />{t("retry")}</Button>
        </>
      ) : null}
    </div>
  );
}

export function ActivityContent({ feed, source, onSource, onOpenRequests, history, ...row }: Omit<RowProps, "item"> & {
  feed: ActivityFeed;
  source: ActivitySource | null;
  onSource: (source: ActivitySource | null) => void;
  onOpenRequests?: () => void;
  history: { pages: ActivityState["pages"]; status: HistoryStatus; error?: Error; loadMore: () => void; retry: () => void };
}) {
  const { t, locale } = useLocale();
  const id = React.useId();
  const openRequests = feed.openRequests ?? 0;
  if (!feed.waiting.length && !feed.sources.length && !source && !history.pages?.some((page) => page.items.length)) {
    return <FirstVisit openRequests={openRequests} onOpenRequests={onOpenRequests} />;
  }
  const waiting = byWait(feed.waiting).filter((item) => !source || item.source === source);
  const handled = handledItems(history.pages, feed.waiting);
  return (
    <>
      <Filters feed={feed} source={source} onSource={onSource} />
      <section aria-labelledby={`${id}-waiting`} className="mt-6">
        <h2 id={`${id}-waiting`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityWaiting")}</h2>
        {waiting.length ? (
          <ul className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
            {waiting.map((item) => <WaitingRow key={item.id} item={item} {...row} />)}
          </ul>
        ) : <NothingWaits source={source} others={feed.waiting.length} openRequests={openRequests} onShowAll={() => onSource(null)} onOpenRequests={onOpenRequests} />}
      </section>
      {handled.length ? (
        <section aria-labelledby={`${id}-handled`} className="mt-8">
          <h2 id={`${id}-handled`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityHandled")}</h2>
          {byDay(handled, row.timeZone).map(({ day, at, items }) => (
            <React.Fragment key={day}>
              {at ? <h3 className="mt-3 mb-1 text-2sm font-medium text-muted-foreground">{dayTitle(at, row.now, row.timeZone, locale)}</h3> : null}
              {/* The clear border lines the rows up with those in the panel above. */}
              <ul className="border-x border-transparent px-1">{items.map((item) => <HandledRow key={item.id} item={item} {...row} />)}</ul>
            </React.Fragment>
          ))}
        </section>
      ) : null}
      {handled.length || history.status !== "end" ? <HistoryEnd status={history.status} error={history.error} pages={history.pages?.length ?? 0} onMore={history.loadMore} onRetry={history.retry} /> : null}
    </>
  );
}

export type RequestsBox = "received" | "sent";

function requestKey(item: Pick<ReceivedDocRequest, "docId" | "memberId">) {
  return `${item.docId}:${item.memberId}`;
}

function requestTime(at: string, now: number, locale: Locale, t: Translate) {
  return now - Date.parse(at) < 60_000 ? t("activityNow") : waited(at, now, locale);
}

function ReceivedOpenRow({ item, now, busy, disabled, notice, onDecide }: {
  item: ReceivedDocRequest;
  now: number;
  busy: "allow" | "decline" | null;
  disabled: boolean;
  notice?: DocRequestAnswer;
  onDecide: (item: ReceivedDocRequest, decision: "allow" | "decline") => void;
}) {
  const { locale, t } = useLocale();
  const copy = DOC_ACCESS_COPY[locale];
  const requester = item.name ?? copy.someone;
  const email = item.email && item.email !== item.name ? item.email : null;
  return (
    <li data-slot="activity-request-received" data-state="open" className="flex flex-col gap-3 rounded-md p-3 text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <FileText aria-hidden strokeWidth={1.7} className="mt-0.5 size-5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2 sm:justify-start">
            <Link href={docReaderPath(item.docId)} className="min-w-0 text-md/[22px] font-semibold break-words text-foreground hover:underline sm:truncate">
              {item.title}
            </Link>
            <span className="shrink-0 text-2sm whitespace-nowrap tabular-nums sm:hidden">{requestTime(item.at, now, locale, t)}</span>
          </div>
          <p className="mt-0.5 truncate text-2sm">
            <span className="font-medium text-foreground">{requester}</span>
            {email ? <> <MetaDot /> {email}</> : null}
          </p>
          {notice ? <p role="alert" className="mt-1.5 text-2sm leading-5 break-words text-foreground">{docAccessText(notice, item, locale, "activity")}</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-8 sm:shrink-0 sm:pl-0">
        <span className="hidden text-2sm whitespace-nowrap tabular-nums sm:inline">{requestTime(item.at, now, locale, t)}</span>
        <Button size="sm" disabled={disabled} focusableWhenDisabled className="max-sm:h-10" onClick={() => onDecide(item, "allow")}>
          {busy === "allow" ? <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : null}
          {copy.allow}
        </Button>
        <Button size="sm" variant="outline" disabled={disabled} focusableWhenDisabled className="max-sm:h-10" onClick={() => onDecide(item, "decline")}>
          {busy === "decline" ? <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : null}
          {copy.decline}
        </Button>
      </div>
    </li>
  );
}

const RECEIVED_OUTCOMES: Record<Exclude<ReceivedDocRequest["state"], "open">, { icon: LucideIcon; key: TranslationKey }> = {
  allowed: { icon: Check, key: "activityRequestStatusAllowed" },
  declined: { icon: X, key: "activityRequestStatusDeclined" },
  ended: { icon: Clock, key: "activityRequestStatusEnded" },
};

function ReceivedHandledRow({ item, now }: { item: ReceivedDocRequest; now: number }) {
  const { locale, t } = useLocale();
  const copy = DOC_ACCESS_COPY[locale];
  const outcome = RECEIVED_OUTCOMES[item.state === "open" ? "ended" : item.state];
  const requester = item.name ?? copy.someone;
  return (
    <li data-slot="activity-request-received" data-state={item.state} className="group/row relative flex flex-col gap-1 rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted sm:flex-row sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <FileText aria-hidden strokeWidth={1.7} className="size-5 shrink-0" />
        <Link href={docReaderPath(item.docId)} className="min-w-0 flex-1 truncate text-sm/[22px] text-foreground hover:underline after:absolute after:inset-0 after:rounded-md">
          {item.title}
        </Link>
        <span className="truncate text-2sm sm:max-w-44">{requester}</span>
      </div>
      <div className="flex items-center justify-between gap-3 pl-8 sm:shrink-0 sm:pl-0">
        <span className="flex items-center gap-1.5 text-2sm whitespace-nowrap sm:font-medium">
          <outcome.icon aria-hidden className="size-3.5 shrink-0 sm:size-4" />
          {t(outcome.key)}
        </span>
        <span className="text-right text-2sm whitespace-nowrap tabular-nums">{requestTime(item.at, now, locale, t)}</span>
        <ChevronRight aria-hidden className="hidden size-4 shrink-0 sm:block" />
      </div>
    </li>
  );
}

function SentRequestRow({ item, now }: { item: SentDocRequest; now: number }) {
  const { locale, t } = useLocale();
  const allowed = item.state === "allowed" && Boolean(item.title);
  const Icon = allowed ? Check : Clock;
  return (
    <li data-slot="activity-request-sent" data-state={item.state} className="group/row relative flex flex-col gap-1 rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted sm:flex-row sm:items-center sm:gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <FileText aria-hidden strokeWidth={1.7} className="size-5 shrink-0" />
        <Link href={docReaderPath(item.docId)} className={cn("min-w-0 flex-1 truncate text-sm/[22px] hover:underline after:absolute after:inset-0 after:rounded-md", allowed ? "font-medium text-foreground" : "text-foreground")}>
          {allowed ? item.title : t("activityRequestDocTitle")}
        </Link>
      </div>
      <div className="flex items-center justify-between gap-3 pl-8 sm:shrink-0 sm:pl-0">
        <span className="flex items-center gap-1.5 text-2sm whitespace-nowrap sm:font-medium">
          <Icon aria-hidden className="size-3.5 shrink-0 sm:size-4" />
          {t(allowed ? "activityRequestStatusAllowed" : "activityRequestStatusSent")}
        </span>
        <span className="text-right text-2sm whitespace-nowrap tabular-nums">{requestTime(item.at, now, locale, t)}</span>
        <ChevronRight aria-hidden className="hidden size-4 shrink-0 sm:block" />
      </div>
    </li>
  );
}

export function ActivityRequestsContent({ requests, box, onBox, now, busyKey, notices, onDecide }: {
  requests: ActivityRequests;
  box: RequestsBox;
  onBox: (box: RequestsBox) => void;
  now: number;
  busyKey: { key: string; decision: "allow" | "decline" } | null;
  notices: Record<string, DocRequestAnswer>;
  onDecide: (item: ReceivedDocRequest, decision: "allow" | "decline") => void;
}) {
  const { t } = useLocale();
  const id = React.useId();
  const receivedOpen = requests.received
    .filter((item) => item.state === "open")
    .toSorted((a, b) => a.at.localeCompare(b.at) || a.docId.localeCompare(b.docId));
  const receivedHandled = requests.received.filter((item) => item.state !== "open");
  const sentPending = requests.sent.filter((item) => item.state === "sent");
  const sentHandled = requests.sent.filter((item) => item.state === "allowed");

  return (
    <>
      <div role="group" aria-label={t("activityRequestsFilter")} className="-mx-4 mt-2 flex gap-0.5 overflow-x-auto px-1.5 py-1 [scrollbar-width:none] sm:mx-0 sm:mt-3 sm:-ml-2 sm:flex-wrap sm:gap-1 sm:overflow-visible sm:px-0">
        {(["received", "sent"] as const).map((each) => {
          const selected = each === box;
          const count = each === "received" ? receivedOpen.length : 0;
          const name = t(each === "received" ? "activityRequestsReceived" : "activityRequestsSent");
          const label = count ? t("activityRequestsReceivedCount", { count }) : name;
          return (
            <button key={each} type="button" aria-pressed={selected} aria-label={label} title={label} onClick={() => onBox(each)}
              className={cn("inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid sm:h-8",
                selected ? "bg-sidebar-accent font-semibold text-foreground" : "font-medium text-muted-foreground hover:bg-accent")}>
              {name}
              {count ? <span className="text-2sm font-normal text-muted-foreground tabular-nums">{count}</span> : null}
            </button>
          );
        })}
      </div>

      {box === "received" ? (
        requests.received.length ? (
          <>
            {receivedOpen.length ? (
              <section aria-labelledby={`${id}-req-waiting`} className="mt-6">
                <h2 id={`${id}-req-waiting`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityWaiting")}</h2>
                <ul className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
                  {receivedOpen.map((item) => {
                    const key = requestKey(item);
                    return <ReceivedOpenRow key={key} item={item} now={now} busy={busyKey?.key === key ? busyKey.decision : null} disabled={busyKey !== null} notice={notices[key]} onDecide={onDecide} />;
                  })}
                </ul>
              </section>
            ) : null}
            {receivedHandled.length ? (
              <section aria-labelledby={`${id}-req-handled`} className={receivedOpen.length ? "mt-8" : "mt-6"}>
                <h2 id={`${id}-req-handled`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityHandled")}</h2>
                <ul className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
                  {receivedHandled.map((item) => <ReceivedHandledRow key={requestKey(item)} item={item} now={now} />)}
                </ul>
              </section>
            ) : null}
          </>
        ) : (
          <div className="mt-6 flex gap-2 rounded-xl border border-dashed border-input bg-card p-4 text-muted-foreground sm:items-center sm:gap-3">
            <CircleCheck aria-hidden strokeWidth={1.7} className="mt-px size-5 shrink-0 self-start" />
            <div className="min-w-0 flex-1">
              <p className="text-md/[22px] font-medium text-foreground">{t("activityRequestsNoneReceived")}</p>
              <p className="mt-0.5 text-2sm">{t("activityRequestsNoneReceivedDesc")}</p>
            </div>
          </div>
        )
      ) : (
        requests.sent.length ? (
          <>
            {sentPending.length ? (
              <section aria-labelledby={`${id}-sent-pending`} className="mt-6">
                <h2 id={`${id}-sent-pending`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityRequestsPending")}</h2>
                <ul className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
                  {sentPending.map((item) => <SentRequestRow key={item.docId} item={item} now={now} />)}
                </ul>
              </section>
            ) : null}
            {sentHandled.length ? (
              <section aria-labelledby={`${id}-sent-handled`} className={sentPending.length ? "mt-8" : "mt-6"}>
                <h2 id={`${id}-sent-handled`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityHandled")}</h2>
                <ul className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
                  {sentHandled.map((item) => <SentRequestRow key={item.docId} item={item} now={now} />)}
                </ul>
              </section>
            ) : null}
          </>
        ) : (
          <div className="mt-6 flex gap-2 rounded-xl border border-dashed border-input bg-card p-4 text-muted-foreground sm:items-center sm:gap-3">
            <CircleCheck aria-hidden strokeWidth={1.7} className="mt-px size-5 shrink-0 self-start" />
            <div className="min-w-0 flex-1">
              <p className="text-md/[22px] font-medium text-foreground">{t("activityRequestsNoneSent")}</p>
              <p className="mt-0.5 text-2sm">{t("activityRequestsNoneSentDesc")}</p>
            </div>
          </div>
        )
      )}
      <p className="mt-6 text-2sm text-muted-foreground">{t("activityRequestsRetention")}</p>
    </>
  );
}

function LoadingRows() {
  return (
    <div className="mt-8 rounded-xl border border-border bg-card p-1">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-center gap-3 p-3">
          <Skeleton className="size-5" />
          <div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-1/2" /></div>
        </div>
      ))}
    </div>
  );
}

/** What waits for the member, what was handled, and team requests (received & sent). */
export function ActivityView() {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const [requestedTab, setRequestedTab] = useTabParam("feed");
  const tab = requestedTab === "requests" ? "requests" : "feed";
  const [box, setBox] = React.useState<RequestsBox>("received");
  const [requested, setRequested] = useTabParam("all", "source");
  const source = ACTIVITY_SOURCES.find((each) => each === requested) ?? null;
  const { data, error, reload, update: updateFeed } = useActivity();
  const history = useActivityHistory(source);
  const requests = useActivityRequests(tab === "requests");
  const [busyKey, setBusyKey] = React.useState<{ key: string; decision: "allow" | "decline" } | null>(null);
  const [notices, setNotices] = React.useState<Record<string, DocRequestAnswer>>({});
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const loaded = data !== undefined;
  const openRequests = requests.data
    ? requests.data.received.filter((item) => item.state === "open").length
    : (data?.openRequests ?? 0);

  const visit = React.useEffectEvent(() => {
    const count = (kind: ActivityItem["kind"]) => data!.waiting.filter((item) => item.kind === kind).length;
    trackProductEvent("waka_activity_opened", { approval_count: count("approval"), goal_count: count("question"), run_count: count("run") });
  });
  React.useEffect(() => { if (loaded) visit(); }, [loaded]);

  // An Undo in a toast can come after the filter changed, so it reads the list that shows by then.
  const updateHistory = React.useRef(history.update);
  React.useEffect(() => { updateHistory.current = history.update; });
  const update = (next: (state: ActivityState) => ActivityState) => {
    void updateFeed((feed) => next({ feed }).feed);
    void updateHistory.current(next);
  };
  const send = async (id: string, change: Parameters<typeof changeActivity>[2]) => {
    const res = await changeActivity(orgId!, id, change);
    return res.status === 200 ? null : typeof res.body.error === "string" ? res.body.error : `HTTP ${res.status}`;
  };
  const failed = (code: string) => toast.error(t("syncError", { error: t(errorCopyKey(code)) }));
  const track = (action: "open" | "undo" | RowChange, item: ActivityItem) => trackProductEvent("waka_activity_action", { action, item: ANALYTICS_ITEM[item.kind] });

  function open(item: ActivityItem) {
    if (!item.outcome) track("open", item);
    if (!item.unread) return;
    const at = new Date().toISOString();
    // The member is on their way to the item, so a failure only brings the dot back.
    void tryChange(update, (state) => applyChange(state, item, "seen", at), (state) => placeItem(state, item), () => send(item.id, "seen"));
  }

  async function change(item: ActivityItem, kind: RowChange) {
    const at = new Date().toISOString();
    const forward = (state: ActivityState) => applyChange(state, item, kind, at), back = (state: ActivityState) => placeItem(state, item);
    const refused = await tryChange(update, forward, back, () => send(item.id, kind));
    if (refused) return failed(refused);
    track(kind, item);
    const undo = async () => {
      const kept = await tryChange(update, back, forward, () => send(item.id, "undo"));
      if (kept) failed(kept);
      else track("undo", item);
    };
    toast(t(kind === "dismiss" ? "activityDismissed" : "activityRemoved", { title: titleOf(item) }), {
      classNames: { title: "line-clamp-1", actionButton: "max-sm:!h-11 max-sm:!min-w-11 max-sm:!justify-center" }, action: { label: t("skillsUndo"), onClick: () => void undo() },
    });
  }

  async function decide(item: ReceivedDocRequest, decision: "allow" | "decline") {
    const key = requestKey(item);
    if (busyKey) return;
    setBusyKey({ key, decision });
    setNotices((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const res = await sendDocRequestAnswer({ docId: item.docId, memberId: item.memberId }, decision);
    const answer: DocRequestAnswer = res.status === 200 && typeof res.body.state === "string"
      ? res.body.state as DocRequestAnswer
      : "failed";
    if (settlesDocRequest(answer)) {
      const settledAt = new Date().toISOString();
      const nextState = answer as Exclude<ReceivedDocRequest["state"], "open">;
      await requests.update((current) => current && {
        ...current,
        received: current.received.map((each) => requestKey(each) === key ? { ...each, state: nextState, at: settledAt } : each),
      });
      await updateFeed((feed) => feed && { ...feed, openRequests: Math.max(0, (feed.openRequests ?? 1) - 1) });
      toast(docAccessText(answer, item, locale, "activity"));
      void requests.reload();
      void reload();
    } else {
      setNotices((prev) => ({ ...prev, [key]: answer }));
    }
    setBusyKey(null);
  }

  return (
    <div className="min-w-0" aria-busy={tab === "requests" ? (!requests.data && !requests.error) : (!data && !error)}>
      <PageHeader title={t("navActivity")} />
      <div className="mt-4">
        <Tabs value={tab} onValueChange={(next) => setRequestedTab(next)}>
          <TabsList aria-label={t("navActivity")}>
            <TabsTrigger value="feed">{t("activityTabFeed")}</TabsTrigger>
            <TabsTrigger value="requests">
              {t("activityTabRequests")}
              {openRequests > 0 ? <span className="ml-1 text-2sm font-normal text-muted-foreground tabular-nums">{openRequests}</span> : null}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {tab === "requests" ? (
        requests.data ? (
          <ActivityRequestsContent requests={requests.data} box={box} onBox={setBox} now={now} busyKey={busyKey} notices={notices} onDecide={(item, decision) => void decide(item, decision)} />
        ) : requests.error ? (
          <div className="mt-8"><PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(requests.error))) })} onRetry={() => void requests.reload()} /></div>
        ) : <LoadingRows />
      ) : data ? (
        <ActivityContent feed={data} source={source} onSource={(next) => setRequested(next ?? "all")} onOpenRequests={() => setRequestedTab("requests")} history={history}
          now={now} timeZone={timeZone} onOpen={open} onChange={(item, kind) => void change(item, kind)} />
      ) : error ? (
        <div className="mt-8"><PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(error))) })} onRetry={() => void reload()} /></div>
      ) : <LoadingRows />}
    </div>
  );
}
