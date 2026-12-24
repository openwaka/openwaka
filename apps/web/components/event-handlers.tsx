"use client";

import { useEffect, useState } from "react";
import { Blocks, ChevronRight, Webhook } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";
import { appNames, deliveryFields, EventDestination, EventFormDialog, type CreatedHandler, type EventChoices, type Selection } from "./event-form-dialog";
import { PageLoadError } from "./page-header";
import { useReminderCopy } from "./reminder-parts";
import { ChannelLogo } from "./brand-icons";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { intervalText } from "@/lib/locale";

const RUN_LABELS = {
  completed: "remindersRunStatusCompleted", failed: "remindersRunStatusFailed", skipped: "eventNothingToSend",
} as const;

type Handler = {
  id: string;
  title: string;
  instruction: string;
  filterDescription: string | null;
  handlerType: "agent" | "script";
  scriptSource: string | null;
  deliveryChannel: "web" | "slack_dm" | "chat";
  deliveryPlatform: "slack" | keyof typeof appNames | null;
  deliverySlackChannel: string | null;
  isCreator: boolean;
  visibility: "personal" | "org";
  status: "active" | "paused";
  lastRunAt: string | null;
  lastRun: { status: keyof typeof RUN_LABELS; output: string | null } | null;
  lastError: string | null;
  canManage: boolean;
  source: { appTriggerId: string | null; appTriggerConfig: Record<string, unknown> | null; lastCheckAt: string | null;
    id: string; name: string; kind: "webhook" | "slack_channel" | "teams_channel" | "app"; connectionId: string | null; missingSubscription: boolean; lastEventAt: string | null; lastError: string | null; slackChannelId: string | null; canManage: boolean };
};

function EventRow({ item, root, setupUrl, onChange, choices }: { item: Handler; choices: EventChoices; root: string; setupUrl?: string; onChange: (next: Handler | null) => void }) {
  const { locale, t, formatAt } = useReminderCopy();
  const zone = useMemberTimeZone();
  const [open, setOpen] = useState(Boolean(setupUrl));
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState(setupUrl);
  const [editing, setEditing] = useState<Selection | null>(null);
  const channel = choices.channels.find(c => c.id === item.deliverySlackChannel);
  const { source, lastRun } = item;
  const active = item.status === "active";
  const webhook = source.kind === "webhook";
  const watch = source.appTriggerId === "web.page_changed" ? source.appTriggerConfig as { url: string; everyMinutes: number } : null;
  const app = source.kind === "app";
  const error = source.lastError ?? "";
  const http = error.match(/HTTP \d+/)?.[0];
  const pageError = watch && error && t(/timed out/.test(error) ? "eventPageTimeout" : /not public/.test(error) ? "eventPagePrivate" :
    /5 MB/.test(error) ? "eventPageLarge" : /sign-in|Sign-in/.test(error) ? "eventPageLogin" :
    /empty|JavaScript/.test(error) ? "eventPageEmpty" : "eventReadFailed");
  const reconnected = app && !watch && source.missingSubscription && !!source.connectionId;
  const sourceError = app && !watch && !reconnected && (source.lastError || source.missingSubscription) &&
    t(!source.connectionId ? "eventAppDisconnected" : source.lastError?.includes("pause") ? "eventAppPauseFailed" : "eventAppAccess");
  const showError = sourceError || (active && pageError);
  const teams = source.kind === "teams_channel";

  async function change(action: "status" | "setup" | "delete" | "delivery") {
    setBusy(true);
    try {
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
        setLink((await result.json()).setupUrl);
        return;
      }
      onChange(action === "delete" ? null : (await result.json()).handler);
      if (action === "delivery") { setEditing(null); return; }
      toast.success(t(action === "delete" ? "eventDeleted" : active ? "eventPaused" : "eventResumed"));
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50">
        <span className="hidden size-8 shrink-0 items-center justify-center rounded-full bg-muted sm:flex">
          {webhook ? <Webhook className="size-4" /> : app ? <Blocks className="size-4" /> : <ChannelLogo id={teams ? "teams" : "slack"} className="size-4" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="w-full truncate text-sm font-medium">{item.title}</span>
          <Badge variant="outline" className="h-auto min-h-5 max-w-full">
            <span className={app ? "whitespace-normal [overflow-wrap:anywhere]" : "truncate"}>{webhook ? "Webhook" : app ? source.name : teams ? "Teams " + source.name : "Slack " + (source.slackChannelId ? source.name : t("eventAllChannels"))}</span>
          </Badge>
          <Badge variant="secondary">{t(item.handlerType === "script" ? "eventTypeScript" : "eventTypeAgent")}</Badge>
          <Badge variant="secondary" className="max-w-full"><span className="truncate">
            {item.deliveryChannel === "chat" ? item.deliveryPlatform && item.deliveryPlatform !== "slack"
              ? !item.isCreator || choices.apps.includes(item.deliveryPlatform) ? appNames[item.deliveryPlatform] : t("eventTargetUnavailable")
              : channel ? "#" + channel.name : t(item.isCreator ? "eventTargetUnavailable" : "eventDeliveryChannel")
              : t(item.deliveryChannel === "slack_dm" ? "eventDeliverySlack" : "eventDeliveryWeb")}
          </span></Badge>
          <Badge variant="secondary">{watch ? t("eventInterval") + " · " + intervalText(watch.everyMinutes, locale) : t("eventFrequency")}</Badge>
        </span>
        <Badge variant={showError ? "destructive" : active ? "success" : "secondary"}>{t(showError ? "eventSourceError" : active ? "remindersFilterActive" : "remindersFilterPaused")}</Badge>
        <ChevronRight className={"size-4 shrink-0 text-muted-foreground " + (open ? "rotate-90" : "")} />
      </button>
      {watch && <div className="flex flex-wrap gap-x-3 gap-y-1 px-4 pt-2 pb-3 text-sm text-muted-foreground sm:pl-[60px]">
        <a className="min-w-0 text-primary underline [overflow-wrap:anywhere]" href={watch.url} target="_blank" rel="noreferrer">{watch.url}</a>
        <span>{t("eventChecked")} · {formatAt(source.lastCheckAt, zone) || "—"}</span>
        {pageError && <span className="text-destructive">{pageError}{http && " " + http}</span>}
      </div>}
      {open && <div className="space-y-3 px-4 pt-3 pb-4 text-sm [overflow-wrap:anywhere] sm:pl-[60px]">
        {app && !watch && <p className="text-muted-foreground">{t("eventLastReceived")} · {formatAt(source.lastEventAt, zone) || "—"}</p>}
        {reconnected && <p>{t("eventAppReconnected")}</p>}
        {sourceError && <p className="text-destructive">{sourceError}</p>}
        <p className="whitespace-pre-wrap">{item.instruction}</p>
        {item.filterDescription && <p>{item.filterDescription}</p>}
        {item.scriptSource && <pre tabIndex={0} aria-label={t("eventScript")}
          className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 [overflow-wrap:normal]">{item.scriptSource}</pre>}
        <p className="text-muted-foreground">
          {webhook && source.name + " · "}{t("remindersColLastRun")} · {formatAt(item.lastRunAt, zone) || "—"}{lastRun && " · " + t(RUN_LABELS[lastRun.status])}
        </p>
        {lastRun?.status === "completed" && lastRun.output && <p className="rounded-lg bg-muted/40 p-3 whitespace-pre-wrap">{lastRun.output}</p>}
        {item.lastError && <div className="rounded-lg bg-destructive/5 p-3 text-destructive">
          <p className="font-medium">{t("eventError")}</p><p className="whitespace-pre-wrap">{item.lastError}</p>
        </div>}
        {editing && <EventDestination choices={choices} value={editing} onChange={setEditing} personal={app && item.visibility === "personal"} />}
        <div className="flex flex-wrap gap-2">
          {item.isCreator && (editing ? <>
            <Button size="sm" disabled={busy || (editing.target === "slack" && !editing.channel)} onClick={() => change("delivery")}>{t("save")}</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(null)}>{t("cancel")}</Button>
          </> : <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(item.deliveryChannel === "chat"
            ? { target: item.deliveryPlatform ?? "slack", channel: channel?.id } : { target: item.deliveryChannel })}>{t("eventChangeDelivery")}</Button>)}
          {item.canManage && <Button variant="outline" size="sm" disabled={busy} onClick={() => change("status")}>
            {t(active ? "remindersActionPause" : "remindersActionResume")}
          </Button>}
          {webhook && source.canManage && <Button variant="outline" size="sm" disabled={busy} onClick={() => change("setup")}>{t("eventNewLink")}</Button>}
          {item.canManage && <Button variant="ghost" size="sm" className="text-destructive" disabled={busy} onClick={() => setDeleting(true)}>{t("delete")}</Button>}
        </div>
        {link && <a className="inline-block text-primary underline" href={link} target="_blank" rel="noreferrer">{t("eventOpenLink")}</a>}
        <AlertDialog open={deleting} onOpenChange={setDeleting}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("eventDeleteTitle", { title: item.title })}</AlertDialogTitle>
              <AlertDialogDescription>{t(watch ? "eventPageDelete" : app ? "eventAppDeleteBody" : "eventDeleteBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
              <AlertDialogAction className="bg-destructive text-destructive-foreground" onClick={() => change("delete")}>{t("delete")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>}
    </li>
  );
}

export function EventHandlers({ orgId, search, creating, onCreatingChange }: {
  orgId: string; search: string; creating: boolean; onCreatingChange: (creating: boolean) => void;
}) {
  const { t } = useReminderCopy();
  const [items, setItems] = useState<Handler[] | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [created, setCreated] = useState<CreatedHandler | null>(null);
  const [choices, setChoices] = useState<EventChoices>({ slackConnected: false, channels: [], apps: [] });
  const root = "/api/orgs/" + encodeURIComponent(orgId) + "/event-triggers";
  useEffect(() => {
    const controller = new AbortController();
    fetch(root, { signal: controller.signal, cache: "no-store" }).then(async res => {
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (controller.signal.aborted) return;
      setItems(data.items);
      setChoices({ slackConnected: data.slackConnected, channels: data.channels ?? [], apps: data.apps ?? [] });
    }).catch(() => { if (!controller.signal.aborted) setItems("error"); });
    return () => controller.abort();
  }, [root, attempt]);
  const form = <EventFormDialog open={creating} root={root} choices={choices} onClose={() => onCreatingChange(false)} onCreated={next => {
    onCreatingChange(false);
    setCreated(next);
    setAttempt(attempt + 1);
  }} />;
  // Keep the dialog in the same position so the initial list response cannot reset an open draft.
  if (items === "error") return <>{form}<PageLoadError message={t("errorGeneric")} onRetry={() => setAttempt(attempt + 1)} /></>;
  if (!items) return <>{form}<p role="status">{t("liveDataLoading")}</p></>;
  const rows = items.filter(item => [item.title, item.instruction, item.source.name].some(field => field.toLowerCase().includes(search.trim().toLowerCase())));
  return <>
    {form}
    <ul aria-label={t("eventHandlers")} className="divide-y divide-divider-subtle overflow-hidden rounded-xl border border-border bg-card">
      {rows.map(item => <EventRow choices={choices} key={item.id} item={item} root={root} setupUrl={created?.id === item.id ? created.setupUrl : undefined} onChange={next => {
        setItems(items => Array.isArray(items) ? items.flatMap(row => row.id === item.id ? (next ?? [])
          : next && row.source.id === next.source.id ? { ...row, source: next.source } : row) : items);
      }} />)}
      {!rows.length && <li className="px-4 py-12 text-center text-sm text-muted-foreground">{t("eventEmpty")}</li>}
    </ul>
  </>;
}
