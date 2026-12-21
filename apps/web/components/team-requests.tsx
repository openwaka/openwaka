"use client";

import type { reviewTeamRequest } from "@waka/db";
import { ArrowLeft, CalendarDays, ChevronDown, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { PersonAvatar } from "@/components/person-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useLocale } from "@/lib/i18n";
import { localeTag } from "@/lib/locale";

type Review = NonNullable<Awaited<ReturnType<typeof reviewTeamRequest>>>;
type Item = Review["item"];
type RowProps = { orgId: string; item: Item };

function useRunUpdates(active: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const refresh = () => { if (document.visibilityState === "visible") router.refresh(); };
    const timer = window.setInterval(refresh, 10000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, router]);
}

function running(item: Item) {
  return item.people.some(p => p.status === "accepted" || p.status === "running");
}

function Status({ status, inbox }: { status: Item["status"]; inbox?: boolean }) {
  const { t } = useLocale();
  const labels = {
    pending: inbox ? "requestWaiting" : "requestPending", withdrawn: "requestWithdrawn", declined: "requestDeclined",
    failed: "requestFailed", accepted: "requestAccepted", running: "requestRunning", completed: "requestCompleted",
  } as const;
  const variant = status === "pending" ? "warning" : status === "failed" ? "destructive"
    : status === "withdrawn" || status === "declined" ? "secondary" : "success";
  return <Badge variant={variant}>{t(labels[status])}</Badge>;
}

function Due({ at }: { at: string | null }) {
  const { locale, t } = useLocale();
  if (!at) return null;
  const date = new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "medium", timeStyle: "short" }).format(new Date(at));
  return <time className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" dateTime={at} suppressHydrationWarning>
    <CalendarDays className="size-3.5" />{t("requestDue", { date })}
  </time>;
}

function useRequestAction({ orgId, item }: RowProps) {
  const { t } = useLocale();
  const router = useRouter();
  const [busy, start] = useTransition();
  function change(body?: object) {
    if (busy || (!body && !window.confirm(t("requestWithdrawConfirm")))) return;
    start(async () => {
      try {
        const result = await fetch(`/api/orgs/${orgId}/team-requests/${item.id}/${body ? "respond" : "withdraw"}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}),
        });
        if (!result.ok) throw new Error();
        const { recipientId } = await result.json();
        if (recipientId) {
          // The durable tick picks up the accepted row if this immediate handoff cannot reach Eve.
          await fetch("/eve/v1/team-requests/" + recipientId, { method: "POST" }).catch(() => undefined);
        }
      } catch {
        toast.error(t("requestError"));
      }
      router.refresh();
    });
  }
  return { busy, change };
}

function Recipients({ item, orgId }: RowProps) {
  const { t } = useLocale();
  const { busy, change } = useRequestAction({ item, orgId });
  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-medium">{t("requestWho")}</h2>
      {!item.withdrawn && <Button disabled={busy} variant="outline" size="sm" onClick={() => change()}>{t("requestWithdraw")}</Button>}
    </div>
    <div className="divide-y rounded-xl border bg-background px-4">
      {item.people.map((p, index) => <div key={index} className="space-y-2 py-3">
        <div className="flex items-center gap-2">
          <PersonAvatar id={p.name} label={p.name} className="size-6 text-xs" />
          <span className="min-w-0 flex-1 font-medium">{p.name}</span><Status status={p.status} />
        </div>
        {p.editedPrompt && <p className="pl-8 whitespace-pre-wrap text-muted-foreground">{t("requestEdited")} · {p.editedPrompt}</p>}
        {p.reportText && <p className="pl-8 whitespace-pre-wrap">{p.reportText}</p>}
      </div>)}
    </div>
  </div>;
}

function SentRow({ item, orgId }: RowProps) {
  const { t } = useLocale();
  return <details className="group">
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 px-4 py-4 hover:bg-muted/50 sm:px-5">
      <div className="min-w-0 flex-1 basis-48 space-y-1">
        <h2 className="font-medium">{item.title}</h2>
        <p className="text-muted-foreground">{item.summary}</p><Due at={item.dueAt} />
      </div>
      {item.withdrawn && <Status status="withdrawn" />}
      <div className="flex items-center gap-2 text-muted-foreground">
        {t("requestProgress", { count: item.counts.accepted, total: item.counts.total })}
        <ChevronDown className="size-4 group-open:rotate-180" />
      </div>
    </summary>
    <div className="bg-muted/40 p-4 sm:p-5"><Recipients item={item} orgId={orgId} /></div>
  </details>;
}

export function TeamRequests({ items, orgId }: { items: Item[]; orgId: string }) {
  const { t } = useLocale();
  useRunUpdates(items.some(running));
  return <div className="mx-auto w-full max-w-[896px] space-y-6 text-sm [overflow-wrap:anywhere]">
    <PageHeader title={t("navTeamRequests")} />
    <Tabs defaultValue="inbox" className="gap-4">
      <TabsList className="h-10 self-start">
        <TabsTrigger value="inbox">{t("requestInbox")}</TabsTrigger>
        <TabsTrigger value="sent">{t("requestOutbox")}</TabsTrigger>
      </TabsList>
      {["inbox", "sent"].map(value => {
        const rows = items.filter(row => row.sent === (value === "sent"));
        return <TabsContent key={value} value={value}>
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {!rows.length && <p className="px-4 py-12 text-center text-muted-foreground">{t(value === "sent" ? "requestSendHelp" : "requestEmpty")}</p>}
            {rows.map(item => item.sent ? <SentRow key={item.id} item={item} orgId={orgId} /> :
              <Link key={item.id} href={`/team-requests/${item.id}`} className="flex items-center gap-3 px-4 py-4 hover:bg-muted/50 sm:px-5">
                <PersonAvatar id={item.sender ?? ""} label={item.sender ?? "?"} />
                <div className="min-w-0 flex-1 space-y-1">
                  <h2 className="font-medium">{item.title}</h2>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                    {item.sender ?? t("requestFormer")}<Due at={item.dueAt} />
                  </div>
                </div>
                <Status status={item.status} inbox /><ChevronRight className="size-4 text-muted-foreground" />
              </Link>)}
          </div>
        </TabsContent>;
      })}
    </Tabs>
  </div>;
}

export function RequestReview({ review, orgId }: { review: Review; orgId: string }) {
  const { t } = useLocale();
  const { item, accounts, slack } = review;
  useRunUpdates(running(item));
  const pending = !item.sent && !item.withdrawn && item.status === "pending";
  const [prompt, setPrompt] = useState(item.prompt);
  const [share, setShare] = useState("");
  const [channel, setChannel] = useState("web");
  const { busy, change } = useRequestAction({ item, orgId });
  const edited = prompt !== item.prompt;
  const sender = item.sender ?? t("requestFormer");
  const decision = { decision: "accept", runChannel: channel, editedPrompt: edited ? prompt : undefined, sharedConnectionId: share || undefined };
  const own = !item.sent && item.people[0];
  return <div className="mx-auto w-full max-w-[720px] space-y-5 text-sm [overflow-wrap:anywhere]">
    <Link href="/team-requests" className="inline-flex items-center gap-2 text-muted-foreground hover:text-foreground">
      <ArrowLeft className="size-4" />{t("navTeamRequests")}
    </Link>
    <PageHeader title={item.title} />
    <div className="flex flex-wrap items-center gap-3">
      <PersonAvatar id={sender} label={sender} /><span className="font-medium">{sender}</span>
      <Due at={item.dueAt} />
      {!item.sent && <Status status={item.status} inbox />}
    </div>
    {item.note && <p className="rounded-lg bg-muted px-4 py-3 whitespace-pre-wrap">{item.note}</p>}
    {item.withdrawn && <p role="status" className="font-medium">{t("requestClosed")}</p>}
    <section className="space-y-2">
      <h2 className="font-medium">{t("requestSummary")}</h2>
      <p className="whitespace-pre-wrap text-muted-foreground">{item.summary}</p>
    </section>
    {item.prompt && <div className="space-y-2">
      <label className="font-medium" htmlFor="request-prompt">{t("requestPrompt")}</label>
      <Textarea id="request-prompt" className="mt-2 min-h-24 text-sm" maxLength={12000} disabled={busy} readOnly={!pending}
        value={pending ? prompt : (own && own.editedPrompt) || item.prompt} onChange={e => setPrompt(e.target.value)} />
    </div>}
    {pending && item.provider && <fieldset disabled={busy} className="space-y-2 rounded-xl border px-4 pb-4">
      <legend className="px-1 font-medium">{t("requestChanges")}</legend>
      <p className="text-muted-foreground">{t(accounts.length ? "requestShare" : "requestNoAccount", { app: item.provider })}</p>
      {[{ id: "", label: t("requestNoShare") }, ...accounts].map(account => <label key={account.id} className="flex items-center gap-2 py-1">
        <input type="radio" name="connection" checked={share === account.id} onChange={() => setShare(account.id)} className="size-4 accent-primary" />
        {account.label || item.provider}
      </label>)}
    </fieldset>}
    {pending && slack && item.prompt && <fieldset disabled={busy} className="flex flex-wrap gap-5">
      <legend className="mb-2 font-medium">{t("requestWhere")}</legend>
      {["web", "slack_dm"].map(value => <label key={value} className="flex items-center gap-2">
        <input className="size-4 accent-primary" type="radio" name="channel" checked={channel === value} onChange={() => setChannel(value)} />
        {t(value === "web" ? "requestWeb" : "requestSlack")}
      </label>)}
    </fieldset>}
    {pending && <div className="space-y-4 border-t pt-4">
      <p className="text-muted-foreground">{t(item.prompt ? "requestDisclosure" : "requestOnly")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={busy} variant="outline" onClick={() => change({ decision: "decline" })}>{t("requestDecline")}</Button>
        <Button disabled={busy || (!!item.prompt && !prompt.trim())} onClick={() => change(decision)}>
          {t(!item.prompt ? "requestAccept" : edited ? "requestRunEdits" : "requestRun")}
        </Button>
      </div>
    </div>}
    {own && own.reportText && <p className="whitespace-pre-wrap">{own.reportText}</p>}
    {item.sent && <Recipients item={item} orgId={orgId} />}
  </div>;
}
