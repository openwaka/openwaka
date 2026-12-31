"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Ban, CalendarDays, Check, CheckCheck, ChevronRight, CircleCheck, Clock, FileText, LoaderCircle, MessageCircle, Reply, RotateCw, Target, Undo2, X, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { ChannelLogo } from "@/components/brand-icons";
import { channelName } from "@/components/channel-card";
import { useNow } from "@/hooks/use-now";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { MetaDot, runStatusKey } from "@/components/reminder-parts";
import { RevealMore } from "@/components/reveal-more";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useActivity, useActivityHistory, useActivityRequests, type HistoryStatus } from "@/hooks/use-activity";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useTabParam } from "@/hooks/use-tab-param";
import { ACTIVITY_SOURCES, type ActivityFeed, type ActivityFilter, type ActivityItem, type ActivityOutcome, type ActivityRequests, type ReceivedDocRequest, type SentDocRequest } from "@/lib/activity";
import { applyChange, byWait, filterSources, handledItems, mergeHandledByDay, mergeWaiting, placeItem, tryChange, visibleHandledRequests, type ActivityEntry, type ActivityState } from "@/lib/activity-feed";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { changeActivity, sendDocRequestAnswer } from "@/lib/api/real-client";
import { plainReasonKey } from "@/lib/channel-view";
import { DOC_ACCESS_COPY, docAccessText, settlesDocRequest, type DocRequestAnswer } from "@waka/protocol/doc-access-copy";
import { docReaderPath } from "@/lib/doc-path";
import { errorCopyKey, loadReasonKey } from "@/lib/error-copy";
import { clock, daysBetween, timeAgo } from "@/lib/goal-days";
import { useLocale, type Locale, type TranslationKey } from "@/lib/i18n";
import { localeTag } from "@/lib/locale";
import { loadErrorText } from "@/lib/org-data";

type Translate = ReturnType<typeof useLocale>["t"];
type RowChange = "dismiss" | "remove";
/** What a button was pressed with. It decides when a row that was put aside closes up. */
type PressedWith = "mouse" | "touch" | "key";
type RowProps = {
  item: ActivityItem;
  now: number;
  timeZone: string;
  /** Why the last change of this row was not saved. */
  problem?: string;
  onOpen: (item: ActivityItem) => void;
  /** `height`: of the row as it stood. */
  onChange: (item: ActivityItem, change: RowChange, by: PressedWith, height: number) => void;
};

/** A row the member just dismissed or removed. It keeps its place, with Undo, so that no other row moves under the pointer. */
export type HeldRow = { item: ActivityItem; change: RowChange; by: PressedWith; height?: number; busy?: boolean; problem?: string };

export type ActivityRequestsState = {
  data?: ActivityRequests;
  loading?: boolean;
  error?: Error;
  retry?: () => void;
  busyKey?: { key: string; decision: "allow" | "decline" } | null;
  notices?: Record<string, DocRequestAnswer>;
  onDecide?: (item: ReceivedDocRequest, decision: "allow" | "decline") => void;
};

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

function filterName(source: ActivityFilter, t: Translate) {
  if (source === "requests") return t("activitySourceRequests");
  if (source === "goal") return t("navGoals");
  if (source === "task") return t("navReminders");
  if (source === "web") return t("activitySourceWeb");
  return source === "teams" ? "Teams" : channelName(source, t);
}

function SourceIcon({ source, className }: { source: ActivityFilter; className?: string }) {
  if (source === "requests") return <FileText aria-hidden strokeWidth={1.7} className={className} />;
  if (source !== "web" && source !== "goal" && source !== "task") return <ChannelLogo id={source} className={className} />;
  const Icon = source === "web" ? MessageCircle : source === "goal" ? Target : CalendarDays;
  return <Icon aria-hidden strokeWidth={1.7} className={className} />;
}

/** "Slack #sales", or the name of the app alone. */
function placeOf({ source, room }: ActivityItem, t: Translate) {
  const name = filterName(source, t);
  return room ? `${name} ${source === "slack" ? "#" : ""}${room}` : name;
}

/** Why a run needs a look, null when it went well. */
function runProblem(run: ActivityItem["run"], t: Translate) {
  if (!run) return null;
  const reason = run.reason ? plainReasonKey(run.reason) : "remindersReasonGeneric", approval = reason === "remindersReasonApprovalRequired";
  if (!approval && (!run.taskOutcome || run.taskOutcome === "completed") && (run.status === "delivered" || run.status === "completed")) return null;
  const status = t(run.taskOutcome === "partial" ? "remindersTaskPartial" : run.taskOutcome === "blocked" ? "remindersTaskBlocked" : runStatusKey(run.status));
  if (approval && run.taskOutcome !== "partial") return { status: t("activityNeedsApproval"), reason: t("activityStopped"), text: t("activityStopped"), failed: false };
  const why = approval ? t("activityNeedsApproval") : reason === "remindersReasonGeneric" ? null : t(reason).replace(/[.。]$/, "");
  return { status, reason: why, text: why ? t("activityRunProblem", { status, reason: why }) : status, failed: run.taskOutcome !== "partial" };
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
    className: cn(className, "cursor-default outline-hidden after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid"),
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

/** Amber waits for the member, blue is a new result and red is a run that failed, as in the sidebar. */
const DOT_TONES = { waiting: "bg-warning-dot", new: "bg-primary", failed: "bg-destructive" };

function UnreadDot({ label, tone, className }: { label: string; tone: keyof typeof DOT_TONES; className?: string }) {
  return <span role="img" aria-label={label} className={cn("size-2 shrink-0 rounded-full", DOT_TONES[tone], className)} />;
}

/** Shows on hover and on keyboard focus in the row, and always where there is no hover. */
function RowButton({ item, change, className, onChange }: { item: ActivityItem; change: RowChange; className?: string; onChange: RowProps["onChange"] }) {
  const { t } = useLocale();
  const pointer = React.useRef("mouse");
  const label = t(change === "dismiss" ? "activityDismiss" : "membersRemove");
  return (
    <button
      type="button"
      aria-label={`${label}: ${titleOf(item)}`}
      onPointerDown={(event) => { pointer.current = event.pointerType; }}
      onClick={(event) => onChange(item, change, event.detail === 0 ? "key" : pointer.current === "mouse" ? "mouse" : "touch", event.currentTarget.closest("li")?.offsetHeight ?? 0)}
      className={cn("relative rounded-md text-2sm font-medium whitespace-nowrap text-count-foreground transition-[opacity,background-color] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid motion-reduce:transition-none",
        "sm:h-7 sm:px-2 sm:hover:bg-count sm:[@media(hover:hover)]:opacity-0 sm:group-hover/row:opacity-100 sm:group-has-focus-visible/row:opacity-100", className)}
    >
      {label}
    </button>
  );
}

function RowProblem({ children, className }: { children?: string; className?: string }) {
  return children ? <p role="alert" className={cn("col-start-2 mt-0.5 text-2sm break-words text-destructive", className)}>{children}</p> : null;
}

/** The place of a row that was put aside, as high as the row was. Undo stands away from where the button was, so a second click hits nothing. */
function HeldRowPlace({ row, onUndo }: { row: HeldRow; onUndo: (row: HeldRow, byKey: boolean) => void }) {
  const { t } = useLocale();
  const undo = React.useRef<HTMLButtonElement>(null);
  const byKey = row.by === "key";
  // The button that had the focus is gone. Go on where it can be taken back.
  React.useEffect(() => { if (byKey) undo.current?.focus({ preventScroll: true }); }, [byKey]);
  const waiting = row.change === "dismiss", title = titleOf(row.item);
  return (
    <li data-slot="activity-held" style={{ minHeight: row.height }} className={cn("grid content-start text-muted-foreground", waiting
      ? "grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 p-3 sm:gap-x-3" : "grid-cols-[1.25rem_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-x-3 px-3 py-2")}>
      <SourceIcon source={row.item.source} className={cn("size-5", waiting && "mt-px")} />
      <p className={cn("truncate", waiting ? "text-md/[22px]" : "text-sm/[22px]")} title={title}>{title}</p>
      <p className={cn("text-2sm", waiting && "col-start-2 mt-0.5")}>
        {t(waiting ? "activityWasDismissed" : "activityWasRemoved")} <MetaDot />{" "}
        <button ref={undo} type="button" disabled={row.busy} aria-label={`${t("skillsUndo")}: ${title}`} onClick={(event) => onUndo(row, event.detail === 0)}
          className="relative rounded-xs font-medium text-foreground underline underline-offset-2 outline-offset-2 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid pointer-coarse:after:-inset-y-3">
          {t("skillsUndo")}
        </button>
      </p>
      <RowProblem className={waiting ? undefined : "col-span-2"}>{row.problem}</RowProblem>
    </li>
  );
}

const rowClass = (item: ActivityItem) => cn("group/row relative grid rounded-md text-muted-foreground transition-colors", (item.href || item.url) && "hover:bg-muted");

function WaitingRow({ item, now, timeZone, problem: notSaved, onOpen, onChange }: RowProps) {
  const { t, locale } = useLocale();
  const problem = runProblem(item.run, t);
  const [lead, sub] = item.kind === "approval" ? [t("activityNeedsApproval"), placeOf(item, t)]
    : item.kind === "question" ? [t("activityNeedsAnswer"), leadsWithQuestion(item) ? item.title : null]
    : [problem?.status ?? t("activityNeedsLook"), problem?.reason];
  const at = item.at && (item.kind === "run" && daysBetween(item.at, now, timeZone) === 0 ? clock(item.at, timeZone) : timeAgo(item.at, now, locale));
  return (
    <li data-item={item.id} className={cn(rowClass(item), "grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-2 p-3 sm:grid-cols-[1.25rem_minmax(0,1fr)_auto_0.5rem_auto_1rem] sm:gap-x-3")}>
      <SourceIcon source={item.source} className="mt-px size-5" />
      <RowTitle item={item} onOpen={onOpen} className="min-w-0 text-md/[22px] font-semibold break-words text-foreground sm:truncate" />
      {/* On a phone the time stands beside the title and the button beside the second line. */}
      <div className="flex h-[22px] items-center justify-end gap-1 sm:contents">
        <span className={cn("text-right text-2sm whitespace-nowrap tabular-nums sm:col-start-5 sm:row-span-2 sm:row-start-1 sm:self-center", locale === "zh" ? "sm:min-w-16" : "sm:min-w-25")}>{at}</span>
        <RowArrow item={item} className="sm:col-start-6 sm:row-span-2 sm:row-start-1 sm:self-center" />
      </div>
      <p className="col-start-2 mt-0.5 truncate text-2sm">
        <span className="font-medium text-foreground">{lead}</span>{sub ? <> <MetaDot /> {sub}</> : null}
      </p>
      <div className="mt-0.5 flex h-5 items-center justify-end gap-1 sm:contents">
        {item.unread ? <UnreadDot label={t("activityUnread")} tone={problem?.failed ? "failed" : "waiting"} className="sm:col-start-4 sm:row-span-2 sm:row-start-1 sm:self-center" /> : null}
        <RowButton item={item} change="dismiss" onChange={onChange}
          className="max-sm:-my-3 max-sm:-mr-3 max-sm:flex max-sm:h-11 max-sm:min-w-11 max-sm:items-end max-sm:justify-end max-sm:px-3 max-sm:pb-3 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:self-center" />
      </div>
      <RowProblem className="max-sm:col-span-2">{notSaved}</RowProblem>
    </li>
  );
}

function HandledRow({ item, now, timeZone, problem: notSaved, onOpen, onChange }: RowProps) {
  const { t, locale } = useLocale();
  const detail = handledDetail(item, t);
  // A run can be over without having gone well. "Completed" would be wrong then.
  const problem = runProblem(item.run, t);
  const outcome = item.outcome === "done" && problem ? { icon: X, key: "activityUnfinished" as const } : OUTCOMES[item.outcome ?? "done"];
  const at = item.at && (now - Date.parse(item.at) < 60_000 ? t("activityNow") : clock(item.at, timeZone));
  return (
    <li data-item={item.id} className={cn(rowClass(item), "grid-cols-[1.5rem_auto_minmax(0,1fr)_auto] gap-x-1 px-3 py-2 sm:grid-cols-[1.25rem_minmax(0,auto)_minmax(0,1fr)_auto_0.5rem_auto_auto_1rem] sm:items-center sm:gap-x-3")}>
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
        {item.unread ? <UnreadDot label={t(item.kind === "run" ? "activityNewResult" : "activityUnread")} tone={problem?.failed ? "failed" : "new"} className="sm:col-start-5 sm:row-start-1" /> : null}
        <RowArrow item={item} className="sm:col-start-8 sm:row-start-1" />
      </div>
      <RowButton item={item} change="remove" onChange={onChange} className="hidden sm:-my-1 sm:col-start-4 sm:row-start-1 sm:block" />
      <RowProblem className="col-span-3 sm:col-span-7">{notSaved}</RowProblem>
    </li>
  );
}

function requestKey(item: Pick<ReceivedDocRequest, "docId" | "memberId">) {
  return `${item.docId}:${item.memberId}`;
}

function requestTime(at: string, now: number, locale: Locale, t: Translate) {
  return now - Date.parse(at) < 60_000 ? t("activityNow") : timeAgo(at, now, locale);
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
            <span className="font-medium text-foreground">{t("activityRequestNeedsAccess")}</span>
            {" "}<MetaDot /> {requester}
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

function ReceivedHandledRow({ item, now, timeZone }: { item: ReceivedDocRequest; now: number; timeZone: string }) {
  const { locale, t } = useLocale();
  const copy = DOC_ACCESS_COPY[locale];
  const outcome = RECEIVED_OUTCOMES[item.state === "open" ? "ended" : item.state];
  const requester = item.name ?? copy.someone;
  const at = now - Date.parse(item.at) < 60_000 ? t("activityNow") : clock(item.at, timeZone);
  return (
    <li data-slot="activity-request-received" data-state={item.state} className="group/row relative grid grid-cols-[1.5rem_auto_minmax(0,1fr)_auto] gap-x-1 rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted sm:grid-cols-[1.25rem_minmax(0,auto)_minmax(0,1fr)_auto_0.5rem_auto_auto_1rem] sm:items-center sm:gap-x-3">
      <FileText aria-hidden strokeWidth={1.7} className="mt-px size-5 sm:m-0" />
      <Link href={docReaderPath(item.docId)} className="col-span-2 min-w-0 cursor-default text-sm/[22px] break-words outline-hidden after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid sm:col-span-1 sm:truncate">
        {item.title}
      </Link>
      <span className="min-w-12 pl-1 text-right text-2sm/[22px] whitespace-nowrap tabular-nums sm:col-start-7 sm:row-start-1 sm:p-0">{at}</span>
      <span className={cn("col-start-2 mt-0.5 flex items-center gap-1 text-2sm whitespace-nowrap sm:col-start-6 sm:row-start-1 sm:mt-0 sm:gap-1.5 sm:font-medium", locale === "zh" ? "sm:w-17" : "sm:w-30")}>
        <outcome.icon aria-hidden className="size-3.5 shrink-0 sm:size-4" />
        {t(outcome.key)}
      </span>
      <span className="col-start-3 mt-0.5 truncate text-2sm sm:row-start-1 sm:mt-0"><span className="sm:hidden"><MetaDot /> </span>{requester}</span>
      <div className="col-start-4 mt-0.5 flex items-center justify-end gap-2 sm:contents">
        <ChevronRight aria-hidden className="size-4 shrink-0 transition-[translate,color] group-hover/row:text-foreground motion-reduce:transition-none sm:col-start-8 sm:row-start-1 sm:group-hover/row:translate-x-0.5 sm:motion-reduce:group-hover/row:translate-x-0" />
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
        <Link href={docReaderPath(item.docId)} className={cn("min-w-0 flex-1 cursor-default truncate text-sm/[22px] outline-hidden after:absolute after:inset-0 after:rounded-md hover:underline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid", allowed ? "font-medium text-foreground" : "text-foreground")}>
          {allowed ? item.title : t("activityRequestDocTitle")}
        </Link>
      </div>
      <div className="flex items-center justify-between gap-3 pl-8 sm:shrink-0 sm:pl-0">
        <span className="flex items-center gap-1.5 text-2sm whitespace-nowrap sm:font-medium">
          <Icon aria-hidden className="size-3.5 shrink-0 sm:size-4" />
          {t(allowed ? "activityRequestStatusAllowed" : "activityRequestStatusSent")}
        </span>
        <span className="text-right text-2sm whitespace-nowrap tabular-nums">{requestTime(item.at, now, locale, t)}</span>
        <ChevronRight aria-hidden className="hidden size-4 shrink-0 transition-[translate,color] group-hover/row:text-foreground motion-reduce:transition-none sm:block sm:group-hover/row:translate-x-0.5 sm:motion-reduce:group-hover/row:translate-x-0" />
      </div>
    </li>
  );
}

function RequestsLoadError({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  const { t } = useLocale();
  return (
    <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3 text-2sm text-muted-foreground">
      <span>{t("activityRequestsLoadFailed", { error: t(errorCopyKey(loadErrorText(error))) })}</span>
      {onRetry ? <Button variant="outline" size="sm" className="max-sm:h-10" onClick={onRetry}><RotateCw />{t("retry")}</Button> : null}
    </div>
  );
}

function Filters({ feed, source, openRequests, showRequestsFilter, onSource }: {
  feed: ActivityFeed;
  source: ActivityFilter | null;
  openRequests: number;
  showRequestsFilter: boolean;
  onSource: (source: ActivityFilter | null) => void;
}) {
  const { t } = useLocale();
  const baseSources = filterSources(feed, source && source !== "requests" ? source : null);
  const filters: (ActivityFilter | null)[] = [null, ...baseSources, ...(showRequestsFilter || source === "requests" ? ["requests" as const] : [])];
  const totalWaiting = feed.waiting.length + openRequests;
  return (
    // One line that scrolls sideways on a phone. The first label stands under the page title.
    <div role="group" aria-label={t("activityFilter")} className="-mx-4 mt-2 flex gap-0.5 overflow-x-auto px-1.5 py-1 [scrollbar-width:none] sm:mx-0 sm:mt-3 sm:-ml-2 sm:flex-wrap sm:gap-1 sm:overflow-visible sm:px-0">
      {filters.map((each) => {
        const name = each ? filterName(each, t) : t("all"), selected = each === source;
        const count = each === null ? totalWaiting : each === "requests" ? openRequests : feed.waiting.filter((item) => item.source === each).length;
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

function NothingWaits({ source, others, onShowAll }: { source: ActivityFilter | null; others: number; onShowAll: () => void }) {
  const { t, locale } = useLocale();
  const name = source ? filterName(source, t) : "";
  return (
    <div className="flex gap-2 rounded-xl border border-dashed border-input bg-card p-4 text-muted-foreground sm:items-center sm:gap-3">
      <CircleCheck aria-hidden strokeWidth={1.7} className="mt-px size-5 shrink-0 self-start" />
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-md/[22px] font-medium text-foreground">
            {source ? t("activityNoneWaitingIn", { source: locale === "zh" && /[a-z]$/i.test(name) ? `${name} ` : name }) : t("activityNoneWaiting")}
          </p>
          <p className="mt-0.5 text-2sm">{others ? t("activityOthersWaiting", { count: others }) : t("activityNoneWaitingDesc")}</p>
        </div>
        {others ? <Button variant="outline" className="self-start max-sm:h-11 sm:self-center" onClick={onShowAll}>{t("activityShowAll")}</Button> : null}
      </div>
    </div>
  );
}

/** For a member who never had an item: what will come here. */
function FirstVisit() {
  const { t } = useLocale();
  const id = React.useId();
  const kinds = [
    ["web", t("activityEmptyApprovals"), t("activityEmptyApprovalsDesc")],
    ["goal", t("activityEmptyGoals"), t("activityEmptyGoalsDesc")],
    ["task", t("navReminders"), t("activityEmptyRunsDesc")],
    ["requests", t("activitySourceRequests"), t("activityEmptyRequestsDesc")],
  ] as const;
  return (
    <section aria-labelledby={id} className="mt-4 max-w-[640px] text-muted-foreground sm:mt-8">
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
          {t("activityOlderError", { reason: t(loadReasonKey(error ? loadErrorText(error) : "")) })}
          <Button variant="outline" size="sm" className="max-sm:h-11" onClick={onRetry}><RotateCw />{t("retry")}</Button>
        </>
      ) : null}
    </div>
  );
}

/** The shape of the page while it loads, with every part where it will be. */
function LoadingRows() {
  return (
    <div aria-hidden>
      <div className="mt-2 flex gap-1 py-1 sm:mt-3">
        {["w-12", "w-16", "w-14", "w-24"].map((width) => <div key={width} className="flex h-11 items-center sm:h-8"><Skeleton className={cn("h-5", width)} /></div>)}
      </div>
      <div className="mt-6 mb-2 flex h-6 items-center"><Skeleton className="h-4 w-36" /></div>
      <div className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex h-[68px] items-start gap-2 p-3 sm:gap-3">
            <Skeleton className="size-5 shrink-0" />
            <div className="flex-1 space-y-2 pt-1"><Skeleton className="h-4 w-2/5" /><Skeleton className="h-3 w-3/5" /></div>
            <Skeleton className="mt-1 h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

const EMPTY_REQUESTS: ActivityRequestsState = {};

const NONE_HELD: HeldRow[] = [];

/** A mouse closes up the rows it put aside when it leaves the list, the keyboard when the focus does. */
function leaving(onLeave: (by: PressedWith) => void) {
  return {
    onPointerLeave: (event: React.PointerEvent) => { if (event.pointerType === "mouse") onLeave("mouse"); },
    onBlur: (event: React.FocusEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null) && document.hasFocus()) onLeave("key");
    },
  };
}

export function ActivityContent({ feed, source, onSource, history, requests = EMPTY_REQUESTS, held = NONE_HELD, problems, onUndo = () => {}, onLeave = () => {}, ...row }: Omit<RowProps, "item" | "problem"> & {
  feed: ActivityFeed;
  held?: HeldRow[];
  /** By item: why its last change was not saved. */
  problems?: Record<string, string>;
  onUndo?: (row: HeldRow, byKey: boolean) => void;
  onLeave?: (change: RowChange, by: PressedWith) => void;
  source: ActivityFilter | null;
  onSource: (source: ActivityFilter | null) => void;
  history: { pages: ActivityState["pages"]; status: HistoryStatus; error?: Error; loadMore: () => void; retry: () => void };
  requests?: ActivityRequestsState;
}) {
  const { t, locale } = useLocale();
  const id = React.useId();
  const received = requests.data?.received ?? [];
  const sent = requests.data?.sent ?? [];
  const openReceived = received.filter((item) => item.state === "open");
  const handledReceived = received.filter((item) => item.state !== "open");
  const openRequestsCount = requests.data ? openReceived.length : (feed.openRequests ?? 0);
  const hasAnyRequests = Boolean(received.length || sent.length || (feed.openRequests ?? 0) > 0);
  const feedHasContent = Boolean(feed.waiting.length || feed.sources.length || history.pages?.some((page) => page.items.length));

  if (!feedHasContent && !source && !hasAnyRequests) {
    if (requests.loading) return <LoadingRows />;
    return (
      <>
        <FirstVisit />
        {requests.error ? <div className="max-w-[640px]"><RequestsLoadError error={requests.error} onRetry={requests.retry} /></div> : null}
      </>
    );
  }

  // A row that was put aside stands where it was, and not yet where it goes.
  const holds = new Map(held.map((each) => [each.item.id, each]));
  const putAside = (change: RowChange) => held.filter((each) => each.change === change && (source === null || each.item.source === source)).map((each) => each.item);
  const waiting = [...feed.waiting.filter((item) => !holds.has(item.id)), ...putAside("dismiss")];
  const waitingEntries: ActivityEntry[] = source === "requests"
    ? mergeWaiting([], openReceived)
    : source === null
      ? mergeWaiting(waiting, openReceived)
      : byWait(waiting).filter((item) => item.source === source).map((item): ActivityEntry => ({ kind: "item", item }));

  const totalWaiting = feed.waiting.length + openRequestsCount;
  const waitingOthers = source === null ? 0 : totalWaiting - waitingEntries.length;
  const showRequestsWaitingLoading = Boolean(requests.loading) && !waitingEntries.length && (source === "requests" || (source === null && openRequestsCount > 0));
  const showRequestsWaitingError = Boolean(requests.error) && !waitingEntries.length && (source === "requests" || (source === null && openRequestsCount > 0));
  const showSent = (source === null || source === "requests") && sent.length > 0;
  const handledFeed = source === "requests" ? [] : [...handledItems(history.pages, [...feed.waiting, ...held.map((each) => each.item)]), ...putAside("remove")];
  const handledReqs = source === "requests"
    ? handledReceived
    : source === null
      ? visibleHandledRequests(handledReceived, handledFeed, history.status)
      : [];
  const handledDays = mergeHandledByDay(handledFeed, handledReqs, row.timeZone);
  const showRetention = (source === null || source === "requests") && (Boolean(received.length || sent.length) || source === "requests");
  const busyKey = requests.busyKey ?? null;
  const notices = requests.notices ?? {};
  const onDecide = requests.onDecide ?? (() => {});

  return (
    <>
      <Filters feed={feed} source={source} openRequests={openRequestsCount} showRequestsFilter={hasAnyRequests} onSource={onSource} />
      <section aria-labelledby={`${id}-waiting`} className="mt-6">
        <h2 id={`${id}-waiting`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityWaiting")}</h2>
        {waitingEntries.length ? (
          <ul {...leaving((by) => onLeave("dismiss", by))} className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
            {waitingEntries.map((entry) => entry.kind === "item"
              ? holds.has(entry.item.id) ? <HeldRowPlace key={entry.item.id} row={holds.get(entry.item.id)!} onUndo={onUndo} />
                : <WaitingRow key={entry.item.id} item={entry.item} problem={problems?.[entry.item.id]} {...row} />
              : (() => {
                const key = requestKey(entry.request);
                return <ReceivedOpenRow key={`req:${key}`} item={entry.request} now={row.now} busy={busyKey?.key === key ? busyKey.decision : null} disabled={busyKey !== null} notice={notices[key]} onDecide={onDecide} />;
              })())}
          </ul>
        ) : showRequestsWaitingLoading ? (
          <div role="status" className="flex items-center gap-2 rounded-xl border border-border bg-card p-4 text-2sm text-muted-foreground">
            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
            {t("activityRequestsLoading")}
          </div>
        ) : showRequestsWaitingError ? (
          <RequestsLoadError error={requests.error!} onRetry={requests.retry} />
        ) : <NothingWaits source={source} others={waitingOthers} onShowAll={() => onSource(null)} />}
        {source === null && requests.error && !showRequestsWaitingError ? <RequestsLoadError error={requests.error} onRetry={requests.retry} /> : null}
      </section>
      {showSent ? (
        <section aria-labelledby={`${id}-sent`} className="mt-8">
          <h2 id={`${id}-sent`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activitySentHeading")}</h2>
          <ul className="flex flex-col gap-0.5 rounded-xl border border-border bg-card p-1">
            {sent.map((item) => <SentRequestRow key={item.docId} item={item} now={row.now} />)}
          </ul>
        </section>
      ) : null}
      {handledDays.length ? (
        <section aria-labelledby={`${id}-handled`} className="mt-8">
          <h2 id={`${id}-handled`} className="mb-2 text-lg/6 font-semibold text-foreground">{t("activityHandled")}</h2>
          <div {...leaving((by) => onLeave("remove", by))}>
          {handledDays.map(({ day, at, entries }) => (
            <React.Fragment key={day}>
              {at ? <h3 className="mt-3 mb-1 text-2sm font-medium text-muted-foreground">{dayTitle(at, row.now, row.timeZone, locale)}</h3> : null}
              {/* The clear border lines the rows up with those in the panel above. */}
              <ul className="border-x border-transparent px-1">
                {entries.map((entry) => entry.kind === "item"
                  ? holds.has(entry.item.id) ? <HeldRowPlace key={entry.item.id} row={holds.get(entry.item.id)!} onUndo={onUndo} />
                    : <HandledRow key={entry.item.id} item={entry.item} problem={problems?.[entry.item.id]} {...row} />
                  : <ReceivedHandledRow key={`req:${requestKey(entry.request)}`} item={entry.request} now={row.now} timeZone={row.timeZone} />)}
              </ul>
            </React.Fragment>
          ))}
          </div>
        </section>
      ) : null}
      {showRetention ? <p className="mt-6 text-2sm text-muted-foreground">{t("activityRequestsRetention")}</p> : null}
      {source !== "requests" && (handledFeed.length || history.status !== "end")
        ? <HistoryEnd status={history.status} error={history.error} pages={history.pages?.length ?? 0} onMore={history.loadMore} onRetry={history.retry} />
        : null}
    </>
  );
}

/** How long Undo stays on a touch screen. */
const TOUCH_UNDO_MS = 7_000;

/** What waits for the member, what they sent, and what was handled, on one unified page. */
export function ActivityView() {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const [requested, setRequested] = useTabParam("all", "source");
  const source: ActivityFilter | null = requested === "requests"
    ? "requests"
    : (ACTIVITY_SOURCES.find((each) => each === requested) ?? null);
  const { data, error, reload, update: updateFeed } = useActivity();
  const history = useActivityHistory(source === "requests" ? null : source, source !== "requests");
  const requests = useActivityRequests(true);
  const [busyKey, setBusyKey] = React.useState<{ key: string; decision: "allow" | "decline" } | null>(null);
  const [notices, setNotices] = React.useState<Record<string, DocRequestAnswer>>({});
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const loaded = data !== undefined;

  const visit = React.useEffectEvent(() => {
    const count = (kind: ActivityItem["kind"]) => data!.waiting.filter((item) => item.kind === kind).length;
    trackProductEvent("waka_activity_opened", { approval_count: count("approval"), goal_count: count("question"), run_count: count("run") });
  });
  React.useEffect(() => { if (loaded) visit(); }, [loaded]);

  // An answer can come after the filter changed, so it goes into the list that shows by then.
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
  const track = (action: "open" | "undo" | RowChange, item: ActivityItem) => trackProductEvent("waka_activity_action", { action, item: ANALYTICS_ITEM[item.kind] });

  function open(item: ActivityItem) {
    if (!item.outcome) track("open", item);
    if (!item.unread) return;
    const at = new Date().toISOString();
    // The member is on their way to the item, so a failure only brings the dot back.
    void tryChange(update, (state) => applyChange(state, item, "seen", at), (state) => placeItem(state, item), () => send(item.id, "seen"));
  }

  const [held, setHeld] = React.useState<HeldRow[]>([]);
  const [problems, setProblems] = React.useState<Record<string, string>>({});
  const [said, setSaid] = React.useState("");
  const saves = React.useRef(new Map<string, Promise<string | null>>());
  const page = React.useRef<HTMLDivElement>(null);
  const focusNext = React.useRef<string | null>(null);
  const letGo = (id: string) => setHeld((rows) => rows.filter((row) => row.item.id !== id));

  async function change(item: ActivityItem, kind: RowChange, by: PressedWith, height: number) {
    const at = new Date().toISOString();
    setHeld((rows) => [...rows.filter((row) => row.item.id !== item.id), { item, change: kind, by, height }]);
    setProblems((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== item.id)));
    setSaid(t(kind === "dismiss" ? "activityDismissed" : "activityRemoved", { title: titleOf(item) }));
    const saving = tryChange(update, (state) => applyChange(state, item, kind, at), (state) => placeItem(state, item), () => send(item.id, kind));
    saves.current.set(item.id, saving);
    const refused = await saving;
    if (!refused) return track(kind, item);
    if (by === "key") focusNext.current = item.id;
    letGo(item.id);
    setSaid("");
    setProblems((all) => ({ ...all, [item.id]: t(kind === "dismiss" ? "activityNotDismissed" : "activityNotRemoved", { reason: t(errorCopyKey(refused)) }) }));
  }

  async function undo(row: HeldRow, byKey: boolean) {
    const { item, change: kind } = row, at = new Date().toISOString();
    setHeld((rows) => rows.map((each) => each.item.id === item.id ? { ...each, busy: true, problem: undefined } : each));
    // When the change itself is refused, the row is back without this.
    if (await saves.current.get(item.id)) return;
    if (byKey) focusNext.current = item.id;
    letGo(item.id);
    setSaid("");
    const kept = await tryChange(update, (state) => placeItem(state, item), (state) => applyChange(state, item, kind, at), () => send(item.id, "undo"));
    if (!kept) return track("undo", item);
    setHeld((rows) => [...rows, { ...row, by: byKey ? "key" : row.by, busy: false, problem: t("activityNotUndone", { reason: t(errorCopyKey(kept)) }) }]);
  }

  // The row that comes back takes the focus that Undo had.
  React.useEffect(() => {
    if (!focusNext.current) return;
    page.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(focusNext.current)}"] :is(a, button)`)?.focus({ preventScroll: true });
    focusNext.current = null;
  }, [held]);
  // A finger never leaves the list, so what it put aside closes up after a while.
  const touched = held.findLast((row) => row.by === "touch" && !row.busy);
  React.useEffect(() => {
    if (!touched) return;
    const timer = window.setTimeout(() => setHeld((rows) => rows.filter((row) => row.by !== "touch" || row.busy)), TOUCH_UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [touched]);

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
    <div ref={page} className="min-w-0" aria-busy={!data && !error}>
      <PageHeader title={t("navActivity")} />
      <p role="status" className="sr-only">{said}</p>
      {data ? (
        <ActivityContent
          feed={data}
          source={source}
          onSource={(next) => { setHeld([]); setRequested(next ?? "all"); }}
          history={history}
          requests={{
            data: requests.data,
            loading: !requests.data && !requests.error,
            error: requests.data ? undefined : requests.error,
            retry: () => void requests.reload(),
            busyKey,
            notices,
            onDecide: (item, decision) => void decide(item, decision),
          }}
          now={now}
          timeZone={timeZone}
          onOpen={open}
          onChange={(item, kind, by, height) => void change(item, kind, by, height)}
          held={held}
          problems={problems}
          onUndo={(row, byKey) => void undo(row, byKey)}
          onLeave={(kind, by) => setHeld((rows) => rows.some((row) => row.change === kind && row.by === by && !row.busy)
            ? rows.filter((row) => row.change !== kind || row.by !== by || row.busy) : rows)}
        />
      ) : error ? (
        <div className="mt-8"><PageLoadError error={loadErrorText(error)} onRetry={() => void reload()} /></div>
      ) : <LoadingRows />}
    </div>
  );
}
