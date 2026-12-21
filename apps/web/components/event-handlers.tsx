"use client";

import { useEffect, useState } from "react";
import { ChevronRight, Webhook } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog";
import { PageLoadError } from "./page-header";
import { useReminderCopy } from "./reminder-parts";
import { ChannelLogo } from "./brand-icons";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";

type Handler = {
  id: string;
  title: string;
  instruction: string;
  filterDescription: string | null;
  status: "active" | "paused";
  lastRunAt: string | null;
  lastError: string | null;
  canManage: boolean;
  source: { id: string; name: string; kind: "webhook" | "slack_channel"; slackChannelId: string | null; canManage: boolean };
};

function EventRow({ item, root, onChange }: { item: Handler; root: string; onChange: (next: Handler | null) => void }) {
  const { t, formatAt } = useReminderCopy();
  const zone = useMemberTimeZone();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const { source } = item;
  const active = item.status === "active";
  const webhook = source.kind === "webhook";

  async function change(action: "status" | "setup" | "delete") {
    setBusy(true);
    try {
      const next = active ? "paused" : "active";
      const result = action === "setup"
        ? await fetch(root + "/sources/" + source.id + "/setup-link", { method: "POST" })
        : await fetch(root + "/handlers/" + item.id, action === "delete" ? { method: "DELETE" } : {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next }),
        });
      if (!result.ok) throw new Error();
      if (action === "setup") {
        setLink((await result.json()).setupUrl);
        return;
      }
      onChange(action === "delete" ? null : (await result.json()).handler);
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
          {webhook ? <Webhook className="size-4" /> : <ChannelLogo id="slack" className="size-4" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="w-full truncate text-sm font-medium">{item.title}</span>
          <Badge variant="outline" className="max-w-full">
            <span className="truncate">{webhook ? "Webhook" : "Slack " + (source.slackChannelId ? source.name : t("eventAllChannels"))}</span>
          </Badge>
          <Badge variant="secondary">{t("eventFrequency")}</Badge>
        </span>
        <Badge variant={active ? "success" : "secondary"}>{t(active ? "remindersFilterActive" : "remindersFilterPaused")}</Badge>
        <ChevronRight className={"size-4 shrink-0 text-muted-foreground " + (open ? "rotate-90" : "")} />
      </button>
      {open && <div className="space-y-3 px-4 pb-4 text-sm [overflow-wrap:anywhere] sm:pl-[60px]">
        <p className="whitespace-pre-wrap">{item.instruction}</p>
        {item.filterDescription && <p>{item.filterDescription}</p>}
        <p className="text-muted-foreground">{webhook && source.name + " · "}{t("remindersColLastRun")} · {formatAt(item.lastRunAt, zone) || "—"}</p>
        {item.lastError && <div className="rounded-lg bg-destructive/5 p-3 text-destructive">
          <p className="font-medium">{t("eventError")}</p>{item.lastError}
        </div>}
        <div className="flex flex-wrap gap-2">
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
              <AlertDialogDescription>{t("eventDeleteBody")}</AlertDialogDescription>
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

export function EventHandlers({ orgId, search }: { orgId: string; search: string }) {
  const { t } = useReminderCopy();
  const [items, setItems] = useState<Handler[] | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const root = "/api/orgs/" + encodeURIComponent(orgId) + "/event-triggers";
  useEffect(() => {
    const controller = new AbortController();
    fetch(root, { signal: controller.signal, cache: "no-store" }).then(async res => {
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!controller.signal.aborted) setItems(data.items);
    }).catch(() => { if (!controller.signal.aborted) setItems("error"); });
    return () => controller.abort();
  }, [root, attempt]);
  if (items === "error") return <PageLoadError message={t("errorGeneric")} onRetry={() => setAttempt(attempt + 1)} />;
  if (!items) return <p role="status">{t("liveDataLoading")}</p>;
  const rows = items.filter(item => [item.title, item.instruction, item.source.name].some(field => field.toLowerCase().includes(search.trim().toLowerCase())));
  return (
    <ul aria-label={t("eventHandlers")} className="divide-y divide-divider-subtle overflow-hidden rounded-xl border border-border bg-card">
      {rows.map(item => <EventRow key={item.id} item={item} root={root} onChange={next => {
        setItems(items => Array.isArray(items) ? items.flatMap(row => row.id === item.id ? (next ?? []) : row) : items);
      }} />)}
      {!rows.length && <li className="px-4 py-12 text-center text-sm text-muted-foreground">{t("eventEmpty")}</li>}
    </ul>
  );
}
