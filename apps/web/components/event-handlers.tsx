"use client";

import { WebhookGuide } from "./webhook-guide";
import { useEffect, useRef, useState } from "react";
import { Link2, Pause, RotateCcw, Send, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "./ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";
import { appNames, canDeliver, deliveryFields, EventDestination, eventRoot, useEventChoices, type Selection } from "./event-form-fields";
import { RowActionsMenu } from "./data-table";
import { AutomationRow, StatusPill, useReminderCopy } from "./reminder-parts";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { pageWatch, sourceState, type EventItem, type EventSource } from "@/lib/event-view-model";
import { intervalText } from "@/lib/locale";
import { isFailing } from "@/lib/reminder-view-model";

const RUN_LABELS = {
  completed: "remindersRunStatusCompleted", failed: "remindersRunStatusFailed", skipped: "eventNothingToSend",
} as const;

/** What starts it, as the row shows it. An app differs by `appTriggerId`. A new kind of source is one case here and one in `sourceState`. */
function EventTrigger({ source }: { source: EventSource }) {
  const { locale, t } = useReminderCopy();
  const watch = pageWatch(source);
  const text = () => {
    if (watch) return t("eventWhenPage", { page: new URL(watch.url).host, interval: intervalText(watch.everyMinutes, locale) });
    switch (source.kind) {
      case "webhook": return t("eventWhenWebhook");
      case "slack_channel": return source.slackChannelId ? t("eventWhenMessage", { channel: "Slack " + source.name }) : t("eventWhenAnySlack");
      case "teams_channel": return t("eventWhenMessage", { channel: "Teams " + source.name });
      case "app": return source.appTriggerId === "gmail.on_message_received" ? t("eventWhenEmail")
        : t("eventWhenApp", { app: source.name.split(" · ")[0] });
    }
  };
  return <>
    <Zap className="size-3.5 shrink-0 text-primary" strokeWidth={1.7} aria-hidden />
    <span className="[overflow-wrap:anywhere]">{text()}</span>
  </>;
}

/** An event automation in the list. It opens in place; its actions are in the row's menu. */
export function EventRow({ item, orgId, setupUrl, onSetupUrl, onChanged }: {
  item: EventItem; orgId: string; onChanged: () => Promise<unknown>;
  /** The newest setup link. The page keeps it, because filters and pages unmount the row and the link is shown once. */
  setupUrl?: string; onSetupUrl: (url: string) => void;
}) {
  const { t, formatAt } = useReminderCopy();
  const zone = useMemberTimeZone();
  const menuRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(Boolean(setupUrl));
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Selection | null>(null);
  const { choices } = useEventChoices(open && item.mine && (item.deliveryChannel === "chat" || editing !== null));
  const { source, lastRun, deliveryPlatform } = item;
  const active = item.status === "active";
  const webhook = source.kind === "webhook";
  // Signed-in sites configure their own sender and credential.
  const needsSetup = webhook && source.canManage && !source.id.startsWith("site_");
  const app = source.kind === "app";
  const watch = pageWatch(source);
  const { problem, notice } = sourceState(source);
  const channel = choices?.channels.find(c => c.id === item.deliverySlackChannel);
  const target = item.deliveryChannel === "slack_dm" ? t("eventDeliverySlack") : item.deliveryChannel === "web" ? t("eventDeliveryWeb")
    : deliveryPlatform && deliveryPlatform !== "slack" ? appNames[deliveryPlatform] : t("eventDeliveryChannel");
  // Only the creator learns which channel it is, and whether Waka can still send there.
  const exactTarget = !choices ? target : channel ? "#" + channel.name
    : deliveryPlatform === "teams" || (deliveryPlatform && deliveryPlatform !== "slack" && choices.apps.includes(deliveryPlatform)) ? target : t("eventTargetUnavailable");

  // Admission sets both timestamps together. A prior success is not evidence for a new event.
  const matched = !!source.lastEventAt && item.lastRunReceivedAt === source.lastEventAt && lastRun;
  const waiting = open && needsSetup && active && !matched;
  useEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    let count = 0;
    const refresh = async () => {
      await onChanged().catch(() => undefined);
      if (!cancelled && ++count < 24) timer = setTimeout(refresh, 5000);
    };
    let timer = setTimeout(refresh, 5000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [waiting, onChanged, setupUrl]);

  async function change(action: "status" | "setup" | "delete" | "delivery") {
    setBusy(true);
    try {
      const root = eventRoot(orgId);
      const next = active ? "paused" : "active";
      const result = action === "setup"
        ? await fetch(root + "/sources/" + source.id + "/setup-link", { method: "POST" })
        : await fetch(root + "/handlers/" + item.id, action === "delete" ? { method: "DELETE" } : {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "delivery" && editing ? deliveryFields(editing) : { status: next }),
        });
      if (!result.ok) {
        if (action === "status" && !active && app && result.status === 409) {
          toast.error(t(watch ? "eventReadFailed" : source.connectionId ? "eventAppAccess" : "eventAppDisconnected"));
          return;
        }
        throw new Error();
      }
      if (action === "setup") {
        onSetupUrl((await result.json()).setupUrl);
        setOpen(true);
        return;
      }
      toast.success(t(action === "delivery" ? "remindersToastSaved" : action === "delete" ? "eventDeleted" : active ? "remindersToastPaused" : "remindersToastResumed", { title: item.title }));
      setEditing(null);
      if (action === "delete") setDeleting(false);
      await onChanged();
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AutomationRow
      item={item}
      channel={item.deliveryChannel === "web" ? "web" : item.deliveryChannel === "slack_dm" ? "slack" : deliveryPlatform ?? "slack"}
      openProps={{ onClick: () => setOpen(!open) }}
      expanded={open}
      trigger={<EventTrigger source={source} />}
      target={target}
      status={<StatusPill status={item.status} failing={active && isFailing(item)} />}
      problem={isFailing(item) ? <span className="text-destructive">{t(problem ? "eventSourceError" : "remindersLastRunFailed")}</span> : null}
      when={watch ? source.lastCheckAt && t("eventCheckedAt", { time: formatAt(source.lastCheckAt, zone) }) : item.lastRunAt ? t("remindersLastRunAt", { time: formatAt(item.lastRunAt, zone) }) : null}
      actions={<>
        {/* Nothing to run without an event, so keep the column of the scheduled rows' Run now empty. */}
        <span aria-hidden className="hidden size-8 md:block" />
        {item.canManage || (webhook && source.canManage) ? <RowActionsMenu label={t("rowActions")} triggerRef={menuRef} disabled={busy}>
          {item.canManage && <DropdownMenuItem onClick={() => change("status")}>
            {active ? <Pause /> : <RotateCcw />}
            {t(active ? "remindersActionPause" : "remindersActionResume")}
          </DropdownMenuItem>}
          {item.mine && <DropdownMenuItem onClick={() => {
            setEditing(item.deliveryChannel === "chat"
              ? { target: deliveryPlatform ?? "slack", channel: item.deliverySlackChannel ?? undefined } : { target: item.deliveryChannel });
            setOpen(true);
          }}>
            <Send />
            {t("eventChangeDelivery")}
          </DropdownMenuItem>}
          {webhook && source.canManage && <DropdownMenuItem onClick={() => change("setup")}>
            <Link2 />
            {t("eventNewLink")}
          </DropdownMenuItem>}
          {item.canManage && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
              <Trash2 />
              {t("delete")}
            </DropdownMenuItem>
          </>}
        </RowActionsMenu> : <span aria-hidden className="size-8" />}
      </>}
    >
      {open && <div className="space-y-3 px-4 pt-3 pb-4 text-sm [overflow-wrap:anywhere] md:pl-[60px]">
        {!needsSetup && setupUrl && <a className="inline-block text-primary underline" href={setupUrl} target="_blank" rel="noreferrer">{t("eventOpenLink")}</a>}
        {needsSetup && <div className="min-w-0 space-y-3 rounded-xl border border-border bg-muted/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong role="status">{t(!active ? "eventPausedGuide" : matched ? RUN_LABELS[matched.status] : source.lastEventAt ? "eventReceived" : "eventWaiting")}</strong>
            <Button size="sm" variant="ghost" onClick={() => void onChanged()}>{t("eventReload")}</Button>
          </div>
          <p>{t("eventNext")}</p>
          <div className="flex flex-wrap items-center gap-3">
            {setupUrl && <a className="rounded-lg bg-primary px-3 py-2 font-medium text-primary-foreground" href={setupUrl} target="_blank" rel="noreferrer">{t("eventOpenLink")}</a>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void change("setup")}>{t("eventNewLink")}</Button>
          </div>
          {item.inboundUrl && <WebhookGuide url={item.inboundUrl} shared={source.webhookAuthMode === "shared_token"} />}
        </div>}
        {editing && <div className="max-w-md space-y-3">
          <EventDestination value={editing} onChange={setEditing} personal={app && item.visibility === "personal"} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || !canDeliver(editing, choices)} onClick={() => change("delivery")}>{t("save")}</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(null)}>{t("cancel")}</Button>
          </div>
        </div>}
        {notice && <p>{t(notice)}</p>}
        {problem && <p className="text-destructive">{t(problem)}{watch && source.lastError?.match(/ \(HTTP \d+\)/)?.[0]}</p>}
        <p className="whitespace-pre-wrap">{item.instruction}</p>
        {item.filterDescription && <p>{item.filterDescription}</p>}
        {item.scriptSource && <pre tabIndex={0} aria-label={t("eventScript")}
          className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 [overflow-wrap:normal]">{item.scriptSource}</pre>}
        <div className="space-y-1 text-muted-foreground">
          <p>{t("eventSource")} · {watch ? <a className="text-primary underline" href={watch.url} target="_blank" rel="noreferrer">{watch.url}</a> : source.name}</p>
          <p>{t("eventType")} · {t(item.handlerType === "script" ? "eventTypeScript" : "eventTypeAgent")}</p>
          <p>{t("remindersFieldTarget")} · {exactTarget}</p>
          {(app || webhook) && !watch && <p>{t("eventLastReceived")} · {formatAt(source.lastEventAt, zone) || "—"}</p>}
          <p>{t("remindersColLastRun")} · {formatAt(item.lastRunAt, zone) || "—"}{lastRun && " · " + t(RUN_LABELS[lastRun.status])}</p>
        </div>
        {lastRun?.status === "completed" && lastRun.output && <p className="rounded-lg bg-muted/40 p-3 whitespace-pre-wrap">{lastRun.output}</p>}
        {item.lastError && <div className="rounded-lg bg-destructive/5 p-3 text-destructive">
          <p className="font-medium">{t("remindersLastRunFailed")}</p><p className="whitespace-pre-wrap">{item.lastError}</p>
        </div>}
      </div>}
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent finalFocus={menuRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("eventDeleteTitle", { title: item.title })}</AlertDialogTitle>
            <AlertDialogDescription>{t(watch ? "eventPageDelete" : app ? "eventAppDeleteBody" : "eventDeleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={busy} onClick={() => change("delete")}>{t("delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AutomationRow>
  );
}
