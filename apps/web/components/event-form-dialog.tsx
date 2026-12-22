"use client";

import { useState } from "react";
import { X } from "lucide-react";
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

export type CreatedHandler = { id: string; setupUrl: string };

function EventForm({ root, onClose, onCreated }: { root: string; onClose: () => void; onCreated: (created: CreatedHandler) => void }) {
  const { t } = useReminderCopy();
  const [title, setTitle] = useState("");
  const [instruction, setInstruction] = useState("");
  const [script, setScript] = useState(false);
  const [source, setSource] = useState("");
  const [saving, setSaving] = useState(false);
  const complete = title.trim() && instruction.trim() && (!script || source.trim());

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!complete || saving) return;
    setSaving(true);
    try {
      const result = await fetch(root, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: title, title, instruction, ...(script && { handlerType: "script", scriptSource: source }) }),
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
        </div>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
          <Button type="submit" disabled={!complete || saving}>{t("eventCreate")}</Button>
        </DialogFooter>
      </form>
    </>
  );
}

/** Create a team webhook with its first handler. The closed dialog unmounts the form, so each opening starts empty. */
export function EventFormDialog({ open, ...form }: { open: boolean; root: string; onClose: () => void; onCreated: (created: CreatedHandler) => void }) {
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) form.onClose(); }}>
      <DialogContent className="gap-4 p-6 sm:max-w-[520px]" showCloseButton={false}>
        <EventForm {...form} />
      </DialogContent>
    </Dialog>
  );
}
