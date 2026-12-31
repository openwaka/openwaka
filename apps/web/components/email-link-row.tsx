"use client";

import * as React from "react";
import { Mail } from "lucide-react";
import { toast } from "sonner";

import { BillingSelect } from "@/components/billing-select";
import { ChannelLogo } from "@/components/brand-icons";
import { ChannelConnectButton, ChannelConnected, ChannelRow } from "@/components/channel-card";
import { CopyField } from "@/components/chat-link-parts";
import { SaveFailure, SaveStatus } from "@/components/settings-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { readEmailChannel, sendJson, updateDefaultEmailOrg, type EmailChannel } from "@/lib/api/real-client";
import { momentText } from "@/lib/dates";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { useAutoSave } from "@/lib/use-auto-save";

/**
 * Email on Chat apps. There is nothing to link: Waka knows a member by the verified email of their account. The row stays
 * hidden until it is known that this team has email.
 */
export function EmailLinkRow({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const [channel, setChannel] = React.useState<EmailChannel>();
  const [loadError, setLoadError] = React.useState<unknown>(null);
  const [open, setOpen] = React.useState(false);

  const load = React.useCallback(() => readEmailChannel(orgId).then(({ status, body }) => {
    if (status === 200) setChannel(body);
    setLoadError(status === 200 ? null : body.error ?? { status });
  }), [orgId]);
  React.useEffect(() => { void load(); }, [load]);

  if (loadError) return <ChannelRow id="email" state={{ is: "error", error: errorCopyKey(loadError), onRetry: () => void load() }} />;
  if (!channel?.configured || !channel.enabled || !channel.address) return null;
  const { address } = channel;
  const label = channel.pending?.length ? t("emailWaiting", { count: channel.pending.length }) : undefined;
  return (
    <>
      <ChannelRow id="email" state={channel.emailVerified
        ? { is: "connected", label, detail: address, openUrl: `mailto:${address}`, manage: () => setOpen(true) }
        : { is: "disconnected", connect: <ChannelConnectButton onClick={() => setOpen(true)} /> }} />
      {open ? <EmailDialog orgId={orgId} channel={channel} address={address} onChange={setChannel} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function EmailDialog({ orgId, channel, address, onChange, onClose }: {
  orgId: string; channel: EmailChannel; address: string; onChange(channel: EmailChannel): void; onClose(): void;
}) {
  const { t, locale } = useLocale();
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState<string>();
  const { save, saves, saving, shown } = useAutoSave();
  const { emailVerified, senderEmail, defaultOrgId, eligibleOrgs } = channel;
  async function decide(token: string, action: "confirm" | "dismiss") {
    setBusy(true);
    setFailed(undefined);
    trackProductEvent("waka_email_confirmation_clicked", { action, org_id: orgId });
    const { status } = await sendJson("/eve/v1/email/confirm", "POST", { token, action, orgId });
    setBusy(false);
    if (status === 200 || status === 410) {
      onChange({ ...channel, pending: channel.pending.filter(mail => mail.token !== token) });
      if (status === 410) toast.error(t("emailNoLongerPending"));
      else toast.success(t(action === "confirm" ? "emailConfirmed" : "emailDismissed"));
    } else setFailed(token);
  }
  // A saved team can have lost email since, and then no longer decides anything.
  const team = eligibleOrgs.some((org) => org.orgId === defaultOrgId) ? defaultOrgId! : orgId;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-card">
              <ChannelLogo id="email" className="size-6" />
            </span>
            {t("channelEmail")}
          </DialogTitle>
        </DialogHeader>

        {emailVerified ? (
          <>
            {channel.pending?.length ? (
              <section className="space-y-3 border-b pb-4 text-sm">
                <div className="space-y-1">
                  <h3 className="font-medium">{t("emailWaiting", { count: channel.pending.length })}</h3>
                  <p className="text-muted-foreground">{t("emailCheckSent")}</p>
                </div>
                {channel.pending.map(mail => (
                  <article key={mail.token} className="space-y-2 rounded-md border p-3">
                    <h4 dir="auto" className="font-medium [overflow-wrap:anywhere]">{mail.subject || t("emailUntitled")}</h4>
                    <p className="text-2sm text-muted-foreground">
                      {momentText(mail.receivedAt, locale)} · {t("emailFiles", { count: mail.attachments })}
                    </p>
                    {mail.preview && <p dir="auto" className="max-h-32 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{mail.preview}</p>}
                    <p className="text-2sm text-muted-foreground">{t("emailExpires", { time: momentText(mail.expiresAt, locale) })}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" disabled={busy || saving("team")} onClick={() => void decide(mail.token, "confirm")}>{t("emailMine")}</Button>
                      <Button size="sm" variant="outline" disabled={busy || saving("team")} onClick={() => void decide(mail.token, "dismiss")}>{t("emailNotMine")}</Button>
                    </div>
                    {failed === mail.token ? <p role="alert" className="text-2sm text-destructive">{t("emailDecisionFailed")}</p> : null}
                  </article>
                ))}
              </section>
            ) : null}
            <div className="space-y-2">
              <ChannelConnected detail={t("emailSendingFrom", { email: senderEmail })} />
              <p className="text-sm text-muted-foreground">{t("emailHowTo")}</p>
              <p className="text-sm text-muted-foreground">{t("emailReplies")}</p>
            </div>
            <CopyField value={address} hint={t("emailAddressHint")} copyLabel={t("emailCopyAddress")} copiedLabel={t("emailAddressCopied")} failedLabel={t("emailCopyFailed")} />
            {eligibleOrgs.length > 1 ? (
              <div className="space-y-2">
                <p className="text-2sm text-muted-foreground">{t("emailTeamHint")}</p>
                <BillingSelect label={t("emailTeam")} value={shown("team", team)} disabled={busy || saving("team")}
                  options={eligibleOrgs.map((org) => ({ value: org.orgId, label: org.orgName }))}
                  onCommit={(next) => void save("team", next, () => updateDefaultEmailOrg(orgId, next), (body) => onChange(body as EmailChannel))} />
                <SaveStatus state={saves.team} />
                <SaveFailure state={saves.team} />
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-sm">{t("emailVerifyFirst", { email: senderEmail })}</p>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>{t("close")}</Button>
          {emailVerified ? <a href={`mailto:${address}`} className={buttonVariants()}><Mail aria-hidden />{t("emailWrite")}</a> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
