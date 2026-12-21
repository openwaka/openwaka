"use client";

import { Copy, Mail } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import useSWR from "swr";

import { SettingsSection, settingsPanel } from "@/components/settings-panel";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { isPlaceholderEmail } from "@/lib/auth/placeholder-email";
import { useLocale } from "@/lib/i18n";

type Inbox = {
  address: string | null;
  localPart: string | null;
  domain: string | null;
  configured: boolean;
  canManage: boolean;
  senders: { id: string; kind: "email" | "domain"; pattern: string }[];
};

export function WorkspaceInboxSettings({ orgId, email }: { orgId: string; email?: string }) {
  const { t } = useLocale();
  const url = `/api/orgs/${orgId}/inbound-email`;
  const { data, error, mutate } = useSWR<Inbox>(url, async (key: string) => {
    const response = await fetch(key);
    if (!response.ok) throw new Error("Inbox unavailable");
    return response.json();
  });
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const address = data?.configured && data.address;

  async function copy() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      trackProductEvent("waka_inbox_address_used", { org_id: orgId, action: "copy" });
      toast.success(t("chatCopied"));
    } catch {
      toast.error(t("chatCopyFailed"));
    }
  }

  async function save(change: { input: string } | { id: string }) {
    if (!data?.canManage || saving) return;
    setSaving(true);
    setInvalid(false);
    try {
      const response = "id" in change
        ? await fetch(url + "/senders/" + change.id, { method: "DELETE" })
        : await fetch(url + "/senders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
      if (response.status === 400) return setInvalid(true);
      if (!response.ok) throw new Error("Save failed");
      const { senders } = await response.json();
      await mutate({ ...data, senders }, { revalidate: false });
      if ("input" in change) setInput("");
    } catch {
      toast.error(t("teamErrorSave"));
      void mutate();
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection title={t("inboxTitle")}>
      {error ? (
        <Button variant="outline" onClick={() => void mutate()}>{t("teamLoadError")} {t("retry")}</Button>
      ) : !data ? <Skeleton className="h-32" /> : (
        <div className={settingsPanel} aria-busy={saving}>
          {address ? (
            <div className="flex flex-wrap items-center gap-3 px-5 py-4">
              <span className="min-w-0 flex-auto text-sm font-medium wrap-anywhere select-all">
                {data.localPart}<wbr />@{data.domain}
              </span>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={copy}><Copy />{t("chatCopyReply")}</Button>
                <a className={buttonVariants({ variant: "outline", size: "sm" })}
                  href={`mailto:${address}?subject=${encodeURIComponent(t("inboxTestSubject"))}`}
                  onClick={() => trackProductEvent("waka_inbox_address_used", { org_id: orgId, action: "test" })}>
                  <Mail />{t("inboxTest")}
                </a>
              </div>
            </div>
          ) : <p className="px-5 py-4 text-sm text-muted-foreground">{t("inboxSetup")}</p>}
          <div className="space-y-3 px-5 py-4">
            <div className="space-y-1">
              <h3 className="text-sm font-medium">{t("inboxSenders")}</h3>
              <p className="text-[13px] text-muted-foreground">{t("inboxDelivery")}</p>
              {!data.canManage && <p className="text-[13px] text-muted-foreground">{t("inboxReadOnly")}</p>}
            </div>
            {!data.senders.length && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning-bg px-3 py-2 text-[13px] text-warning">
                <span>{t("inboxEmpty")}</span>
                {data.canManage && email && !isPlaceholderEmail(email) && (
                  <Button size="xs" variant="outline" disabled={saving} onClick={() => save({ input: email })}>
                    {t("inboxAllowMine")}
                  </Button>
                )}
              </div>
            )}
            {data.canManage && (
              <form onSubmit={event => { event.preventDefault(); void save({ input }); }}>
                <div className="flex gap-2">
                  <Input value={input} aria-label={t("inboxInput")} placeholder={t("inboxInput")} autoCapitalize="none"
                    autoComplete="off" disabled={saving} aria-invalid={invalid} maxLength={254}
                    onChange={event => { setInput(event.target.value); setInvalid(false); }} />
                  <Button type="submit" disabled={saving || !input.trim()}>{t("inboxAllow")}</Button>
                </div>
                {invalid && <p role="alert" className="mt-2 text-[13px] text-destructive">{t("inboxInvalid")}</p>}
              </form>
            )}
          </div>
          {data.senders.map(sender => (
            <div key={sender.id} role="group" aria-label={sender.pattern} className="flex items-center gap-2 px-5 py-3">
              <span className="min-w-0 flex-1 text-sm wrap-anywhere">{sender.pattern}</span>
              <Badge variant="secondary">{t(sender.kind === "email" ? "inboxEmail" : "inboxDomain")}</Badge>
              {data.canManage && (
                <Button size="sm" variant="ghost" disabled={saving} onClick={() => save({ id: sender.id })}>{t("membersRemove")}</Button>
              )}
            </div>
          ))}
        </div>
      )}
    </SettingsSection>
  );
}
