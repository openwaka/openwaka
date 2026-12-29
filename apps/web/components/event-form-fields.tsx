"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import { Textarea } from "./ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { TaskChannelLogo, useReminderCopy } from "./reminder-parts";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { useDemo } from "@/lib/state";

const FIELD_LABEL = "text-2sm font-medium text-foreground";
const SCRIPT_EXAMPLE = `import json, sys

event = json.load(sys.stdin)
if event["total"] >= 100:
    print("Large order:", event["id"])`;

const SAMPLE_EVENT = `{"id": "A-1042", "total": 480}`;

export type CreatedEvent = { id: string; setupUrl: string };
export const appNames = { whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage", teams: "Microsoft Teams" };
type TeamsChoices = { options: { id: string; name: string; personal: boolean }[]; partial: boolean };
type EventChoices = { teamsConnected?: boolean; teams?: TeamsChoices; apps: (keyof typeof appNames)[]; slackConnected: boolean; channels: { id: string; name: string }[] };

type EventTarget = "web" | "slack_dm" | "slack" | keyof typeof appNames;
export type Selection = { target: EventTarget; channel?: string };

export function deliveryFields({ target, channel }: Selection) {
  if (target === "teams") return { deliveryChannel: "chat", deliveryPlatform: "teams", deliveryTeamsTarget: channel };
  return target === "web" || target === "slack_dm" ? { deliveryChannel: target }
    : { deliveryChannel: "chat", deliveryPlatform: target, deliverySlackChannel: channel };
}

/** Where the current member can send results. Names every Slack channel, so ask only when something shows them. */
export function useEventChoices(needed = true, loadTeams = false) {
  const { organizationId } = useDemo();
  const { data, error, reload } = useOrgResource(needed && organizationId ? orgResources.eventDestinations(organizationId) : null);
  const destinations = data as EventChoices | undefined;
  const teams = useOrgResource(needed && loadTeams && destinations?.teamsConnected && organizationId ? orgResources.eventTeams(organizationId) : null);
  return { choices: destinations && { ...destinations, teams: teams.error ? undefined : teams.data as TeamsChoices | undefined },
    error, reload, teamsError: teams.error, retryTeams: teams.reload };
}

/**
 * Whether this form can choose it. A saved channel may be gone, or not be known yet while the channels load.
 * Only creation in the web form loads verified Teams choices.
 */
export const canDeliver = ({ target, channel }: Selection, choices?: EventChoices) =>
  target === "teams" ? !!choices?.teamsConnected && !!choices.teams?.options.some(option => option.id === channel) :
  target === "slack" ? Boolean(choices?.channels.some(c => c.id === channel)) : target === "web" || (target === "slack_dm" ? !!choices?.slackConnected : !!choices?.apps.includes(target));

export function EventDestination({ value, onChange, personal, error }: {
  value: Selection; onChange: (next: Selection) => void; personal?: boolean; error?: string;
}) {
  const { t } = useReminderCopy();
  const { choices, error: loadError, reload } = useEventChoices();
  const targets: EventTarget[] = ["web"];
  if (choices?.slackConnected) targets.push("slack_dm");
  if (choices) targets.push(...choices.apps);
  if (choices?.channels.length) targets.push("slack");
  const channel = choices?.channels.find(c => c.id === value.channel);
  const label = (target: EventTarget) => <span className="flex items-center gap-2">
    <TaskChannelLogo channel={target === "slack_dm" ? "slack" : target} className="size-4" />
    {target === "web" ? t("eventDeliveryWeb") : target === "slack_dm" ? t("eventDeliverySlack") : target === "slack" ? t("eventDeliveryChannel") : appNames[target]}
  </span>;
  return <div className="min-w-0 space-y-2">
    <span className={"block " + FIELD_LABEL}>{t("remindersFieldTarget")}</span>
    <Select value={value.target} onValueChange={target => { if (target) onChange({ target }); }}>
      <SelectTrigger className="w-full" aria-label={t("remindersFieldTarget")}><SelectValue>{label(value.target)}</SelectValue></SelectTrigger>
      <SelectContent>{targets.map(target => <SelectItem key={target} value={target}>{label(target)}</SelectItem>)}</SelectContent>
    </Select>
    {value.target === "slack" && <>
      <Select value={channel?.id ?? null} onValueChange={channel => { if (channel) onChange({ ...value, channel }); }}>
        <SelectTrigger className="w-full min-w-0" aria-label={t("eventDeliveryChannel")}>
          <SelectValue className="min-w-0">
            <span className="truncate">{channel ? "#" + channel.name : t(choices || loadError ? "eventChooseChannel" : "eventChannelsLoading")}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent>{choices?.channels.map(c => <SelectItem key={c.id} value={c.id}>#{c.name}</SelectItem>)}</SelectContent>
      </Select>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <p className="text-2sm text-muted-foreground">{t(personal ? "eventSharedAccount" : "eventSharedChannel")}</p>
    </>}
    {choices && !choices.slackConnected && <Link href="/channels" className="text-2sm text-primary underline">{t("eventConnectSlack")}</Link>}
    {loadError && <p role="alert" className="flex items-center gap-2 text-xs text-destructive">
      {t("eventTargetsFailed")}
      <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>{t("retry")}</Button>
    </p>}
  </div>;
}

/** Run the script on a sample event in the sandbox. Nothing is saved or sent. */
function ScriptPreview({ root, source }: { root: string; source: string }) {
  const { t } = useReminderCopy();
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState(SAMPLE_EVENT);
  const [running, setRunning] = useState(false);
  const [preview, setPreview] = useState<{ source: string; sample: string; output: string | null; error: string | null } | null>(null);

  const result = preview?.source === source && preview.sample === sample ? preview : null;

  async function run() {
    try {
      JSON.parse(sample);
    } catch {
      setPreview({ source, sample, error: t("eventInvalidSample"), output: null });
      return;
    }
    setRunning(true);
    setPreview(null);
    try {
      const response = await fetch(root + "/preview-script", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scriptSource: source, samplePayload: sample }),
      });
      if (!response.ok) throw new Error();
      const { output, error } = await response.json();
      setPreview({ source, sample, output, error });
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="rounded-lg border border-border">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className={"flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left hover:bg-muted/50 " + FIELD_LABEL}>
        <ChevronRight className={"size-4 shrink-0 text-muted-foreground " + (open ? "rotate-90" : "")} />{t("eventTestScript")}
      </button>
      {open && <div className="space-y-2 px-3 pb-3">
        <label htmlFor="event-sample" className={FIELD_LABEL}>{t("eventSample")}</label>
        <Textarea id="event-sample" maxLength={16000} rows={3} spellCheck={false} autoCapitalize="off" autoCorrect="off"
          className="field-sizing-fixed resize-y font-mono text-xs leading-5 md:text-xs" value={sample} onChange={event => setSample(event.target.value)} />
        <Button type="button" variant="outline" size="sm" disabled={running || !source.trim()} onClick={run}>
          {t(running ? "eventPreviewRunning" : "eventRunPreview")}
        </Button>
        <div role="status">
          {result && (result.error || result.output
            ? <pre tabIndex={0} aria-label={t(result.error ? "eventError" : "eventPreviewOutput")}
              className={"max-h-48 overflow-auto rounded-lg p-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] " +
                (result.error ? "bg-destructive/5 text-destructive" : "bg-muted/40")}>{result.error ?? result.output}</pre>
            : <p className="text-sm text-muted-foreground">{t("eventNoOutput")}</p>)}
        </div>
      </div>}
    </div>
  );
}

export type EventDraft = { script: boolean; scriptSource: string; delivery: Selection };
export const NEW_EVENT_DRAFT: EventDraft = { script: false, scriptSource: "", delivery: { target: "web" } };

export const eventRoot = (orgId: string) => "/api/orgs/" + encodeURIComponent(orgId) + "/event-triggers";

/** Create a team webhook with its first automation. Null when the request was rejected. */
export async function createWebhookAutomation(orgId: string, title: string, instruction: string, draft: EventDraft): Promise<CreatedEvent | null> {
  try {
    const result = await fetch(eventRoot(orgId), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: title, title, instruction, ...deliveryFields(draft.delivery), ...(draft.script && { handlerType: "script", scriptSource: draft.scriptSource }) }),
    });
    if (!result.ok) return null;
    const { handlerId, setupUrl } = await result.json();
    return { id: handlerId, setupUrl };
  } catch {
    return null;
  }
}

/** The event side of "When should it start?". The console can only create webhooks; Waka sets up apps and channels in chat. */
export function EventFields({ value, onChange, errors }: {
  value: EventDraft; onChange: (next: EventDraft) => void; errors: { script?: string; target?: string };
}) {
  const { t } = useReminderCopy();
  const { organizationId } = useDemo();
  return (
    <>
      <div className="space-y-2">
        <span className={"block " + FIELD_LABEL}>{t("eventType")}</span>
        <Tabs value={value.script ? "script" : "agent"} onValueChange={next => onChange({ ...value, script: next === "script" })}>
          <TabsList aria-label={t("eventType")}>
            <TabsTrigger value="agent" className="flex-none px-3 text-2sm">{t("eventTypeAgent")}</TabsTrigger>
            <TabsTrigger value="script" className="flex-none px-3 text-2sm">{t("eventTypeScript")}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {value.script && <div className="space-y-2">
        <label htmlFor="event-script" className={FIELD_LABEL}>{t("eventScript")}</label>
        <Textarea id="event-script" maxLength={16000} rows={8} spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off"
          aria-invalid={errors.script ? true : undefined}
          className="field-sizing-fixed resize-y overflow-auto font-mono text-xs leading-5 whitespace-pre md:text-xs"
          placeholder={SCRIPT_EXAMPLE} value={value.scriptSource} onChange={event => onChange({ ...value, scriptSource: event.target.value })} />
        {errors.script && <p className="text-xs text-destructive">{errors.script}</p>}
        {organizationId && <ScriptPreview root={eventRoot(organizationId)} source={value.scriptSource} />}
      </div>}
    </>
  );
}

/** Show the available apps first. Load the Teams directory only after selecting Teams. */
export function WebhookDestination({ value, onChange, error }: {
  value: Selection; onChange: (next: Selection) => void; error?: string;
}) {
  const { t } = useReminderCopy();
  const isTeams = value.target === "teams";
  const { choices, error: failure, reload, teamsError, retryTeams } = useEventChoices(true, isTeams);
  const teams = choices?.teams;
  const selected = teams?.options.find(option => option.id === value.channel);
  const [teamsSearch, setTeamsSearch] = useState("");
  const filtered = teams?.options.filter(option => !option.personal && option.name.toLowerCase().includes(teamsSearch.trim().toLowerCase())) ?? [];
  const personal = teams?.options.find(option => option.personal);
  const [search, setSearch] = useState("");
  const slack = value.target === "slack_dm" || value.target === "slack";
  const channels = choices?.channels ?? [];
  const picked = channels.find(c => c.id === value.channel);
  const query = search.trim().replace(/^#/, "").toLowerCase();
  const matches = channels.filter(c => c.name.toLowerCase().includes(query));
  const targets: EventTarget[] = ["web"];
  if (choices?.slackConnected) targets.push("slack_dm");
  if (choices) targets.push(...choices.apps);
  if (choices?.teamsConnected) targets.push("teams");
  const name = (target: EventTarget) => target === "web" ? t("eventDeliveryWeb")
    : target === "slack_dm" ? t("eventDeliverySlack") : target === "slack" ? t("eventDeliveryChannel") : appNames[target];
  const unavailable = choices && !canDeliver(value, choices);
  return <div className="min-w-0 space-y-3">
    <span className={FIELD_LABEL}>{t("remindersFieldTarget")}</span>
    <div className="grid grid-cols-3 gap-2" role="group" aria-label={t("remindersFieldTarget")}>
      {targets.map(target => <button key={target} type="button"
        aria-pressed={target === "slack_dm" ? slack : value.target === target}
        className="relative flex min-w-0 flex-col items-center gap-2 rounded-xl border border-border px-1 py-3 text-xs font-medium hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:text-primary"
        onClick={() => { if (value.target !== target && !(target === "slack_dm" && slack)) onChange({ target }); }}>
        <TaskChannelLogo channel={target === "slack_dm" ? "slack" : target} className="size-6" />
        <span className="max-w-full [overflow-wrap:anywhere]">{target === "slack_dm" ? "Slack" : name(target)}</span>
      </button>)}
    </div>
    {slack && choices?.slackConnected && channels.length > 0 && <Tabs value={value.target}
      onValueChange={target => { if (target === "slack" || target === "slack_dm") onChange({ target }); }}>
      <TabsList aria-label="Slack">
        <TabsTrigger value="slack_dm">{t("eventDeliverySlack")}</TabsTrigger>
        <TabsTrigger value="slack">{t("eventDeliveryChannel")}</TabsTrigger>
      </TabsList>
    </Tabs>}
    {value.target === "slack" && channels.length > 0 && <>
      <input type="search" className="w-full rounded-lg border border-input px-3 py-2 text-sm" value={search}
        aria-label={t("eventSearch")} placeholder={t("eventSearch")} onChange={e => setSearch(e.target.value)} />
      <div className="max-h-36 overflow-auto text-sm">
        {matches.map(c => <button type="button" className="block w-full truncate rounded-md px-2 py-1.5 text-left hover:bg-muted aria-pressed:bg-primary/5 aria-pressed:text-primary"
          key={c.id} aria-pressed={picked?.id === c.id} onClick={() => onChange({ target: "slack", channel: c.id })}>#{c.name}</button>)}
        {!matches.length && <p>{t("eventNoMatches")}</p>}
      </div>
      <p className="text-2sm text-muted-foreground">{t("eventSharedChannel")}</p>
    </>}
    {isTeams && choices?.teamsConnected && <div className="space-y-2 text-sm">
      {teamsError || teams?.partial ? <div role="status">{t("eventTeamsPartial")} <Button size="sm" variant="outline" type="button" onClick={() => void retryTeams()}>{t("retry")}</Button></div>
        : !teams && <p role="status">{t("eventTeamsLoading")}</p>}
      {teams && <>
        {personal ? <button type="button" className="w-full rounded-lg border p-2 text-left aria-pressed:border-primary aria-pressed:text-primary"
          aria-pressed={selected?.id === personal.id} onClick={() => onChange({ target: "teams", channel: personal.id })}>{t("eventTeamsPrivate")}</button>
          : !teams.partial && <p className="text-muted-foreground">{t("eventTeamsStart")}</p>}
        <input type="search" className="w-full rounded-lg border border-input px-3 py-2" value={teamsSearch}
          aria-label={t("eventTeamsSearch")} placeholder={t("eventTeamsSearch")} onChange={e => setTeamsSearch(e.target.value)} />
        <div className="max-h-36 overflow-auto">
          {filtered.map(option => <button type="button" key={option.id} aria-pressed={selected?.id === option.id}
            className="block w-full rounded-md px-2 py-1.5 text-left [overflow-wrap:anywhere] hover:bg-muted aria-pressed:bg-primary/5 aria-pressed:text-primary"
            onClick={() => onChange({ target: "teams", channel: option.id })}>{option.name}</button>)}
          {!filtered.length && !teams.partial && <p>{t("eventNoMatches")}</p>}
        </div>
        <p className="text-2sm text-muted-foreground">{t("eventTeamsPost")}</p>
      </>}
    </div>}
    {failure ? <p role="alert">{t("eventTargetsFailed")} <Button type="button" size="sm" variant="outline" onClick={() => void reload()}>{t("retry")}</Button></p>
      : !choices ? <p className="text-xs text-muted-foreground">{t("eventChannelsLoading")}</p>
        : !isTeams && !choices.slackConnected && <Link className="block text-2sm text-primary underline" href="/channels">{t("eventConnectSlack")}</Link>}
    <p className="text-sm font-medium [overflow-wrap:anywhere]">Webhook → {isTeams && choices?.teamsConnected ? (selected ? selected.personal ? t("eventTeamsPrivate") : selected.name : t("eventTeamsChoose")) : unavailable ? t(value.target === "slack" && !value.channel ? "eventChooseChannel" : "eventTargetUnavailable") : picked ? "#" + picked.name : name(value.target)}</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <p className="text-2sm text-muted-foreground">{t("eventTeamCanSee")}</p>
  </div>;
}
