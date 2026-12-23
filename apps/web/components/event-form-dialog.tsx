"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import { Textarea } from "./ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { TaskChannelLogo, useReminderCopy } from "./reminder-parts";

const FIELD_LABEL = "text-[13px] font-medium text-foreground";
const SCRIPT_EXAMPLE = `import json, sys

event = json.load(sys.stdin)
if event["total"] >= 100:
    print("Large order:", event["id"])`;

const SAMPLE_EVENT = `{"id": "A-1042", "total": 480}`;

export type CreatedHandler = { id: string; setupUrl: string };
export const appNames = { whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage" };
export type EventChoices = { apps: (keyof typeof appNames)[]; slackConnected: boolean; channels: { id: string; name: string }[] };
type FormProps = { root: string; choices: EventChoices; onClose: () => void; onCreated: (created: CreatedHandler) => void };

export type EventTarget = "web" | "slack_dm" | "slack" | keyof typeof appNames;
export type Selection = { target: EventTarget; channel?: string };

export function deliveryFields({ target, channel }: Selection) {
  return target === "web" || target === "slack_dm" ? { deliveryChannel: target }
    : { deliveryChannel: "chat", deliveryPlatform: target, deliverySlackChannel: channel };
}

export function EventDestination({ choices, value, onChange, personal }: {
  choices: EventChoices; value: Selection; onChange: (next: Selection) => void; personal?: boolean;
}) {
  const { t } = useReminderCopy();
  const targets: EventTarget[] = ["web"];
  if (choices.slackConnected) targets.push("slack_dm");
  targets.push(...choices.apps);
  if (choices.channels.length) targets.push("slack");
  const label = (target: EventTarget) => <span className="flex items-center gap-2">
    <TaskChannelLogo channel={target === "slack_dm" ? "slack" : target} className="size-4" />
    {target === "web" ? t("eventDeliveryWeb") : target === "slack_dm" ? t("eventDeliverySlack") : target === "slack" ? t("eventDeliveryChannel") : appNames[target]}
  </span>;
  return <div className="min-w-0 space-y-2">
    <span className={"block " + FIELD_LABEL}>{t("eventDelivery")}</span>
    <Select value={value.target} onValueChange={target => { if (target) onChange({ target }); }}>
      <SelectTrigger className="w-full" aria-label={t("eventDelivery")}><SelectValue>{label(value.target)}</SelectValue></SelectTrigger>
      <SelectContent>{targets.map(target => <SelectItem key={target} value={target}>{label(target)}</SelectItem>)}</SelectContent>
    </Select>
    {value.target === "slack" && <>
      <Select value={value.channel ?? null} onValueChange={channel => { if (channel) onChange({ ...value, channel }); }}>
        <SelectTrigger className="w-full min-w-0" aria-label={t("eventDeliveryChannel")}>
          <SelectValue className="min-w-0" placeholder={t("eventChooseChannel")}>
            {id => <span className="truncate">{id ? "#" + (choices.channels.find(c => c.id === id)?.name ?? id) : t("eventChooseChannel")}</span>}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>{choices.channels.map(c => <SelectItem key={c.id} value={c.id}>#{c.name}</SelectItem>)}</SelectContent>
      </Select>
      <p className="text-[13px] text-muted-foreground">{t(personal ? "eventSharedAccount" : "eventSharedChannel")}</p>
    </>}
    {!choices.slackConnected && <Link href="/channels" className="text-[13px] text-primary underline">{t("eventConnectSlack")}</Link>}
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
        className={"flex w-full items-center gap-1.5 rounded-lg px-3 py-2.5 text-left hover:bg-muted/50 " + FIELD_LABEL}>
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

function EventForm({ root, choices, onClose, onCreated }: FormProps) {
  const { t } = useReminderCopy();
  const [title, setTitle] = useState("");
  const [instruction, setInstruction] = useState("");
  const [script, setScript] = useState(false);
  const [source, setSource] = useState("");
  const [delivery, setDelivery] = useState<Selection>({ target: "web" });
  const [saving, setSaving] = useState(false);
  const complete = (delivery.target !== "slack" || delivery.channel) && title.trim() && instruction.trim() && (!script || source.trim());

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!complete || saving) return;
    setSaving(true);
    try {
      const result = await fetch(root, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: title, title, instruction, ...deliveryFields(delivery), ...(script && { handlerType: "script", scriptSource: source }) }),
      });
      if (!result.ok) throw new Error();
      const { handlerId, setupUrl } = await result.json();
      toast.success(t("eventCreated"));
      onCreated({ id: handlerId, setupUrl });
    } catch {
      toast.error(t("errorGeneric"));
      setSaving(false);
    }
  }

  return (
    <>
      <div className="flex items-center gap-3">
        <DialogTitle className="flex-1">{t("eventNewWebhook")}</DialogTitle>
        <DialogClose render={<Button variant="ghost" size="icon-sm" className="-mr-1.5" aria-label={t("close")} />}>
          <X className="size-[18px]" />
        </DialogClose>
      </div>
      <form onSubmit={create} className="min-w-0 space-y-4">
        <div className="space-y-2">
          <label htmlFor="event-title" className={FIELD_LABEL}>{t("remindersFieldTitle")}</label>
          <Input id="event-title" maxLength={100} placeholder={t("eventTitlePlaceholder")} value={title} onChange={event => setTitle(event.target.value)} />
        </div>
        <div className="space-y-2">
          <span className={"block " + FIELD_LABEL}>{t("eventType")}</span>
          <Tabs value={script ? "script" : "agent"} onValueChange={value => setScript(value === "script")}>
            <TabsList aria-label={t("eventType")}>
              <TabsTrigger value="agent" className="flex-none px-3 text-[13px]">{t("eventTypeAgent")}</TabsTrigger>
              <TabsTrigger value="script" className="flex-none px-3 text-[13px]">{t("eventTypeScript")}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className="space-y-2">
          <label htmlFor="event-instruction" className={FIELD_LABEL}>{t(script ? "eventPurpose" : "remindersFieldInstruction")}</label>
          <Textarea id="event-instruction" maxLength={2000} rows={2} className="text-sm leading-normal" placeholder={t("eventInstructionPlaceholder")}
            value={instruction} onChange={event => setInstruction(event.target.value)} />
        </div>
        {script && <div className="space-y-2">
          <label htmlFor="event-script" className={FIELD_LABEL}>{t("eventScript")}</label>
          <Textarea id="event-script" maxLength={16000} rows={8} spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off"
            className="field-sizing-fixed resize-y overflow-auto font-mono text-xs leading-5 whitespace-pre md:text-xs"
            placeholder={SCRIPT_EXAMPLE} value={source} onChange={event => setSource(event.target.value)} />
          <ScriptPreview root={root} source={source} />
        </div>}
        <EventDestination choices={choices} value={delivery} onChange={setDelivery} />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
          <Button type="submit" disabled={!complete || saving}>{t("eventCreate")}</Button>
        </DialogFooter>
      </form>
    </>
  );
}

/** Create a team webhook with its first handler. The closed dialog unmounts the form, so each opening starts empty. */
export function EventFormDialog({ open, ...form }: { open: boolean } & FormProps) {
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) form.onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto p-6 sm:max-w-[520px]" showCloseButton={false}>
        <EventForm {...form} />
      </DialogContent>
    </Dialog>
  );
}
