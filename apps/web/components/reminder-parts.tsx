"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, LoaderCircle, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { ChannelLogo } from "@/components/brand-icons";
import { MetaItems } from "@/components/meta-items";
import { PersonAvatar } from "@/components/person-avatar";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { describeSchedule, formatClockIn } from "@/lib/api/reminder-view-model";
import { plainReasonKey, reasonDetail } from "@/lib/channel-view";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type Locale, type TranslationKey } from "@/lib/i18n";
import { failingRun, latestRunProblem } from "@/lib/reminder-view-model";
import { runPath } from "@/lib/run-link";
import { runInProgress, runNotSent, type RunStatus } from "@waka/db/turn-outcome";
import { useDemo, type DeliveryChannel, type PersonRef, type ReminderItem } from "@/lib/state";

/**
 * A task made in a private chat-app chat, Slack or Teams: the web cannot retarget it, and run records carry no body
 * text (the server enforces the same in isPrivateChatTask). A web chat task is the member's own console conversation,
 * so it is managed like any console task.
 */
export function isPrivateChat(item: Pick<ReminderItem, "chatId" | "chatType" | "channel">): boolean {
  if (item.chatId === null || item.channel === "web") return false;
  return item.chatType !== "group" || item.channel === "slack" || item.channel === "teams";
}

/** Someone else's chat-app task: only its creator can run it now (isCreatorOnlyTask on the server). */
export function isCreatorOnly(item: Pick<ReminderItem, "chatId" | "chatType" | "channel" | "mine">): boolean {
  return isPrivateChat(item) && !item.mine;
}

/** A team task in a channel or group. An admin who can open it can change its instruction (instructionError on the server). */
export function isRoomTask(item: Pick<ReminderItem, "chatType" | "visibility">): boolean {
  return item.visibility === "org" && item.chatType === "group";
}

/** Explain web limits on chat-app tasks without telling the creator it is someone else's chat or blocking instructions. */
export function privateChatNoteKey(item: Pick<ReminderItem, "mine" | "channel" | "chatType" | "visibility">): TranslationKey {
  if (isRoomTask(item) && (item.channel === "teams" || !item.mine)) return "remindersRoomNote";
  return item.mine ? "remindersOwnChatAppNote" : "remindersPrivateChatNote";
}

/** The logo of where a task delivers: the chat-app brand mark, or a plain chat icon for web chat. */
export function TaskChannelLogo({ channel, className }: { channel: DeliveryChannel; className?: string }) {
  if (channel === "web") return <MessageSquare aria-hidden strokeWidth={1.9} className={cn("text-muted-foreground", className)} />;
  return <ChannelLogo id={channel} className={className} />;
}

export function MetaDot() {
  return (
    <span aria-hidden className="text-input-hover">
      ·
    </span>
  );
}

export function statusKey(status: ReminderItem["status"]): TranslationKey {
  return status === "active"
    ? "remindersStatusActive"
    : status === "paused"
      ? "remindersStatusPaused"
      : status === "completed"
        ? "remindersStatusCompleted"
        : "remindersStatusCancelled";
}

/**
 * A Record over RunStatus instead of a switch with a default: every status needs copy before it compiles, and no value
 * falls into "Pending" by default (a stale `claimed` run used to show as Pending forever).
 */
const RUN_STATUS_KEY: Record<RunStatus, TranslationKey> = {
  pending: "remindersRunStatusPending",
  running: "remindersRunStatusRunning",
  awaiting_continuation: "remindersRunStatusAwaitingContinuation",
  awaiting_reply: "remindersRunStatusAwaitingReply",
  delivered: "remindersRunStatusDelivered",
  completed: "remindersRunStatusCompleted",
  failed: "remindersRunStatusFailed",
  unknown: "remindersRunStatusUnknown",
  missed: "remindersRunStatusMissed",
  skipped: "remindersRunStatusSkipped",
};

export function runStatusKey(status: RunStatus): TranslationKey {
  return RUN_STATUS_KEY[status];
}

/**
 * When a schedule runs. Every other time on the pages is the viewer's own. This rule keeps the automation's time zone and
 * names it when that is another one.
 */
export function scheduleText(item: Pick<ReminderItem, "schedule" | "timeZone">, viewerZone: string, locale: Locale) {
  const text = describeSchedule(item.schedule, locale);
  return item.timeZone === viewerZone || item.schedule?.kind === "interval" ? text : `${text} ${item.timeZone}`;
}

/** Text and time formatting shared by the list, calendar and detail views. */
export function useReminderCopy() {
  const { locale, t } = useLocale();

  const formatAt = React.useCallback(
    (value: string | null, timeZone: string) => {
      if (!value) return "";
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? value : formatClockIn(date, timeZone, locale);
    },
    [locale],
  );

  /** Show the original destination or the creator's WhatsApp conversation. Telegram and iMessage tasks always come from their chat. */
  const targetLabel = (item: Pick<ReminderItem, "chatId" | "mine" | "createdBy" | "channel">) => {
    if (item.channel === "web") return t("remindersChannelWeb");
    if (item.channel === "teams") return "Microsoft Teams";
    if (item.channel === "slack") return t("remindersTargetSlack");
    if (item.channel === "telegram") return "Telegram";
    if (item.channel === "imessage") return "iMessage";
    if (item.chatId) return t("remindersTargetWhatsappP2p");
    return item.mine || !item.createdBy
      ? t("remindersTargetWhatsapp")
      : t("remindersTargetCreatorWhatsapp", { name: item.createdBy.name });
  };

  /** Reason and details for a run. Missed slots have no reason code, so explain that the service was offline. */
  const runReason = (run: { status: string; reason?: string | null; canResend?: boolean }) => {
    if (run.status === "failed" && run.canResend) {
      // Say first what to repair before sending the result again.
      const cause = plainReasonKey(run.reason);
      return { label: (cause === "remindersReasonGeneric" ? "" : t(cause) + " ") + t("remindersResultSaved"), detail: null };
    }
    if (run.status === "unknown" && run.reason?.endsWith("_delivery_unknown")) return { label: t("remindersResultUnknown"), detail: null };
    if (run.status === "missed" && !run.reason) return { label: t("remindersRecordMissedReason"), detail: null };
    // A delivered reply can still leave out a step that needed approval.
    if (!run.reason || (run.status === "delivered" && run.reason !== "approval_required")) return null;
    return { label: t(run.status === "delivered" ? "remindersReasonApprovalSkipped" : plainReasonKey(run.reason)), detail: reasonDetail(run.reason) };
  };

  /** Explains the failure shown next to the task title. */
  const lastRunProblem = (item: ReminderItem): string | null => {
    const run = latestRunProblem(item);
    if (!run) return null;
    if (run.status === "unknown") return t("remindersResultUnknown");
    if (run.status === "missed") return t("remindersLastRunMissed");
    return run.reason ? t("remindersLastRunFailedReason", { reason: t(plainReasonKey(run.reason)) }) : t("remindersLastRunFailed");
  };

  return { locale, t, formatAt, targetLabel, runReason, lastRunProblem };
}

export function ReminderStatusPill({ item, active }: { item: ReminderItem; active?: boolean }) {
  return <StatusPill status={item.status} failing={Boolean(failingRun(item))} active={active} />;
}

/** The state of an automation, a failure first: a dot and a word, the same in the list and on its page. A list leaves out Active, which most are. */
export function StatusPill({ status, failing, active = false }: { status: ReminderItem["status"]; failing: boolean; active?: boolean }) {
  const { t } = useLocale();
  if (status === "active" && !failing && !active) return null;
  return (
    <span className={cn("inline-flex items-center gap-1.5", failing && "text-destructive")}>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", failing ? "bg-destructive" : status === "active" ? "bg-success-dot" : "bg-input-hover")} />
      {failing ? t("remindersPillFailing") : t(statusKey(status))}
    </span>
  );
}

/** What became of a press on Run now: where it runs, how it ended, or why it did not start. */
export type RunNow = { runId: string; status: RunStatus; reused: boolean } | { error: string };

/** The result of Run now, beside the button that was pressed. `run` is the run as the last read has it. */
export function RunNowNote({ itemId, result, link = true }: { itemId: string; result: RunNow; link?: boolean }) {
  const { t } = useLocale();
  if ("error" in result) return <span role="alert" className="text-destructive">{t("remindersRunRefused", { reason: t(errorCopyKey(result.error)) })}</span>;
  const running = runInProgress(result.status);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <span role="status" className={cn("inline-flex items-center gap-1.5", running ? "text-primary" : result.reused ? "text-muted-foreground" : runNotSent(result.status) ? "text-destructive" : "text-success")}>
        {running ? <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" /> : null}
        {result.reused && !running ? t("remindersRunRecent") : t(running ? "remindersRunStatusRunning" : runStatusKey(result.status))}
      </span>
      {link ? (
        <Link href={runPath(itemId, result.runId)} className="pointer-events-auto relative rounded-xs font-medium text-foreground underline underline-offset-2 after:absolute after:-inset-x-2 after:-inset-y-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid">
          {t("remindersRunOpen")}
        </Link>
      ) : null}
    </span>
  );
}

/** Show the creator's avatar at the start of the row, falling back to the icon of the channel it delivers to. */
function CreatorAvatar({ person, channel }: { person: PersonRef | null; channel: DeliveryChannel }) {
  if (person) return <PersonAvatar id={person.id} label={person.name} />;
  return (
    <span aria-hidden className="flex size-[30px] shrink-0 items-center justify-center rounded-full bg-muted">
      <TaskChannelLogo channel={channel} className="size-4" />
    </span>
  );
}

/**
 * One row of the Automations list, whatever starts it. The whole row is a button that opens the automation, with its
 * actions layered above. `when` is the next or last run; a phone shows it on its own line. The arrow points down on a
 * row that opens in place and to the right on one that opens its page.
 */
export function AutomationRow({
  item, channel, openProps, trigger, target, status, problem, note, failed, when, actions, expanded, children,
}: {
  item: Pick<ReminderItem, "title" | "status" | "createdBy" | "visibility">;
  channel: DeliveryChannel;
  openProps: React.ComponentProps<"button">;
  trigger: React.ReactNode;
  target: string;
  status: React.ReactNode;
  problem: React.ReactNode;
  /** What the last press on Run now led to. It takes the place of `when`, so that the rows below stay where they are. */
  note?: React.ReactNode;
  /** The note is a reason to read, on a line of its own. */
  failed?: boolean;
  when: string | null;
  actions: React.ReactNode;
  /** Set for a row that opens in place. */
  expanded?: boolean;
  children?: React.ReactNode;
}) {
  const { t } = useLocale();
  const side = failed || !note ? when : note;
  const Arrow = expanded === undefined ? ChevronRight : ChevronDown;
  return (
    <li>
      <div className="relative flex min-h-[72px] items-center gap-3.5 px-4 py-3 transition-colors hover:bg-row-hover">
        <button
          type="button"
          aria-label={t("remindersOpenRuns", { title: item.title })}
          aria-expanded={expanded}
          {...openProps}
          className="absolute inset-0 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
        />
        <span className="pointer-events-none relative" title={item.createdBy?.name ?? t("remindersCreatorUnknown")}>
          <CreatorAvatar person={item.createdBy} channel={channel} />
        </span>
        <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-1">
          <span className={cn("truncate text-sm font-medium", item.status === "active" ? "text-foreground" : "text-muted-foreground")}>
            {item.title}
          </span>
          <MetaItems className="text-2sm text-muted-foreground">
            {status}
            {trigger}
            <><TaskChannelLogo channel={channel} className="size-3.5" />{target}</>
            {item.visibility === "org" ? t("scopeTeam") : null}
            {problem}
          </MetaItems>
          {failed ? <span className="text-2sm">{note}</span> : null}
          {side ? <span className="text-2sm text-muted-foreground md:hidden">{side}</span> : null}
        </div>
        {side ? (
          <span className="pointer-events-none relative hidden shrink-0 text-2sm whitespace-nowrap text-muted-foreground tabular-nums md:inline">
            {side}
          </span>
        ) : null}
        <div className="relative flex items-center justify-end gap-0.5">{actions}</div>
        <Arrow
          className={cn("pointer-events-none relative size-4 shrink-0 text-subtle-foreground transition-transform motion-reduce:transition-none", expanded && "rotate-180")}
          strokeWidth={1.7}
          aria-hidden
        />
      </div>
      {children}
    </li>
  );
}

/** The task's channel is ready: your own WhatsApp tasks need your WhatsApp linked (only yours can be judged here). */
export function useChannelReady() {
  const { connectedChannels } = useDemo();
  return (item: Pick<ReminderItem, "mine" | "channel">) => item.channel !== "whatsapp" || !item.mine || connectedChannels.includes("whatsapp");
}

/** Pause, resume, cancel and run now, shared by the list and detail pages. Run now tells its result where it was pressed (`RunNowNote`). */
export function useReminderActions() {
  const { toggleReminderStatus, keepReminder, cancelReminder, runReminderNow } = useDemo();
  const { t } = useLocale();
  const [submittingRunId, setSubmittingRunId] = React.useState<string | null>(null);

  const toggle = (item: ReminderItem) => {
    const pausing = item.status === "active";
    return toggleReminderStatus(item.id).then((result) => {
      if (result.ok) {
        toast.success(t(pausing ? "remindersToastPaused" : "remindersToastResumed", { title: item.title }));
        return true;
      }
      toast.error(t(pausing ? "remindersErrorPause" : "remindersErrorResume", { title: item.title }), {
        description: t(errorCopyKey(result.error)),
      });
      return false;
    });
  };

  const keep = (item: ReminderItem) =>
    keepReminder(item.id).then((result) => {
      if (result.ok) toast.success(t("remindersToastSaved", { title: item.title }));
      else toast.error(t(errorCopyKey(result.error)));
    });

  const cancel = (item: ReminderItem) =>
    cancelReminder(item.id).then((result) => {
      if (result.ok) toast.success(t("remindersToastCancelled", { title: item.title }));
      else toast.error(t("remindersErrorCancel", { title: item.title }), { description: t(errorCopyKey(result.error)) });
      return result.ok;
    });

  const run = async (item: ReminderItem): Promise<RunNow | null> => {
    if (submittingRunId) return null;
    setSubmittingRunId(item.id);
    try {
      const result = await runReminderNow(item.id);
      return result.ok ? { runId: result.occurrenceId, status: result.status, reused: result.reused } : { error: result.error };
    } catch {
      return { error: "rejected" };
    } finally {
      setSubmittingRunId(null);
    }
  };

  return { toggle, keep, cancel, run, submittingRunId };
}

/** Cancellation is final, so ask for confirmation. */
export function ReminderCancelDialog({
  target,
  onClose,
  onConfirm,
  finalFocus,
}: {
  target: ReminderItem | null;
  onClose: () => void;
  onConfirm: (item: ReminderItem) => void;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  const { t } = useLocale();
  return (
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent finalFocus={finalFocus} className="gap-4 p-6 data-[size=default]:sm:max-w-[420px]">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("remindersCancelDialogTitle", { title: target?.title ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription className="text-sm leading-normal">{t("remindersCancelDialogDesc")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("remindersCancelDialogKeep")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (target) onConfirm(target);
              onClose();
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {t("remindersCancelDialogConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
