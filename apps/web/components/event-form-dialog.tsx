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
import { useReminderCopy } from "./reminder-parts";

const FIELD_LABEL = "text-[13px] font-medium text-foreground";
const SCRIPT_EXAMPLE = `import json, sys

event = json.load(sys.stdin)
if event["total"] >= 100:
    print("Large order:", event["id"])`;

const SAMPLE_EVENT = `{"id": "A-1042", "total": 480}`;

export type CreatedHandler = { id: string; setupUrl: string };
type FormProps = { root: string; slackConnected: boolean; onClose: () => void; onCreated: (created: CreatedHandler) => void };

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

function EventForm({ root, slackConnected, onClose, onCreated }: FormProps) {
  const { t } = useReminderCopy();
  const [title, setTitle] = useState("");
  const [instruction, setInstruction] = useState("");
  const [script, setScript] = useState(false);
  const [source, setSource] = useState("");
  const [delivery, setDelivery] = useState<"web" | "slack_dm">("web");
  const [saving, setSaving] = useState(false);
  const complete = title.trim() && instruction.trim() && (!script || source.trim());

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!complete || saving) return;
    setSaving(true);
    try {
      const result = await fetch(root, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: title, title, instruction, deliveryChannel: delivery, ...(script && { handlerType: "script", scriptSource: source }) }),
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
        <div className="space-y-2">
          <span className={"block " + FIELD_LABEL}>{t("eventDelivery")}</span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Tabs value={delivery} onValueChange={value => setDelivery(value === "slack_dm" ? value : "web")}>
              <TabsList aria-label={t("eventDelivery")}>
                <TabsTrigger value="web" className="flex-none px-3 text-[13px]">{t("eventDeliveryWeb")}</TabsTrigger>
                <TabsTrigger value="slack_dm" disabled={!slackConnected} className="flex-none px-3 text-[13px]">{t("eventDeliverySlack")}</TabsTrigger>
              </TabsList>
            </Tabs>
            {!slackConnected && <Link href="/channels" className="text-[13px] text-primary underline">{t("eventConnectSlack")}</Link>}
          </div>
        </div>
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
