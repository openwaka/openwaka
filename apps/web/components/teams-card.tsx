"use client";

import * as React from "react";
import { ChannelLogo } from "@/components/brand-icons";
import { ChannelCard, ChannelConnected, ChannelOpenLink } from "@/components/channel-card";
import { CopyField, LinkWaiting } from "@/components/chat-link-parts";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { disconnectTeamsConnection, issueTeamsBindCode, readTeamsConnection, updateTeamsSettings } from "@/lib/api/real-client";
import { qrCountdown } from "@/lib/channel-view";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { parseTeamsBindCode, parseTeamsConnection, type TeamsConnection, type TeamsSettings } from "@/lib/teams-connection-view";

type Props = {
  orgId: string;
  botName: string;
  since: string;
  openOnLoad: boolean;
  connection?: TeamsConnection;
  loadError?: TranslationKey;
  retry(): void;
  update(next: TeamsConnection): void;
};

export function TeamsCard({ orgId, botName, since, openOnLoad, connection, loadError, retry, update }: Props) {
  const { t } = useLocale();
  const [open, setOpen] = React.useState(openOnLoad && !connection?.connected);
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<TranslationKey>();
  async function save(change: Partial<TeamsSettings> | "disconnect") {
    if (busy || !connection?.canManage) return;
    setBusy(true);
    setError(undefined);
    const result = await (change === "disconnect" ? disconnectTeamsConnection(orgId) : updateTeamsSettings(orgId, change));
    setBusy(false);
    setConfirming(false);
    const next = result.status === 200 ? parseTeamsConnection(result.body) : null;
    if (next) update(next);
    else setError(errorCopyKey(result.body.error ?? { status: result.status }));
  }

  if (!connection) return (
    <ChannelCard id="teams" status={<p role="alert">{t(loadError ?? "errorGeneric")}</p>}
      action={<Button variant="outline" size="sm" onClick={retry}>{t("retry")}</Button>} />
  );

  const { connected, canManage, tenantName, manifestUrl, openUrl } = connection;
  if (!connected) return (
    <>
      <ChannelCard id="teams" status={<p>{t(canManage ? "botsPhaseNotBound" : "teamsAskAdmin")}</p>}
        action={canManage ? <Button variant="outline" size="sm" onClick={() => setOpen(true)}>{t("teamsConnect")}</Button> : null} />
      {canManage && open ? (
        <TeamsConnectDialog orgId={orgId} botName={botName} connection={connection} onClose={() => setOpen(false)}
          onStatus={next => { setOpen(false); update(next); }} />
      ) : null}
    </>
  );

  return (
    <>
      <ChannelCard
        id="teams"
        status={
          <>
            <ChannelConnected label={tenantName ? t("slackConnectedTo", { workspace: tenantName }) : t("slackConnected")} detail={since} />
            <p>{t("teamsHowToChat", { name: botName })}</p>
            {canManage ? ([
              ["allowTeamAccountsInChannels", t("teamsTeamAccounts")],
              ["allowExternalChannels", t("teamsExternalChannels")],
            ] as const).map(([key, label]) => (
              <div className="flex items-center gap-2 pt-1" key={key}>
                <Switch aria-label={label} checked={connection[key]} disabled={busy}
                  onCheckedChange={enabled => void save({ [key]: enabled })} />
                <span>{label}</span>
              </div>
            )) : null}
            {error ? <p role="alert" className="text-destructive">{t(error)}</p> : null}
          </>
        }
        action={
          <>
            {openUrl ? <ChannelOpenLink href={openUrl} /> : null}
            {canManage ? <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirming(true)}>{t("botsConfigureRemoveBtn")}</Button> : null}
          </>
        }
        footer={manifestUrl ? <a href={manifestUrl} download className="text-[13px] underline underline-offset-2">{t("teamsDownload")}</a> : null}
      />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("teamsDisconnectTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("teamsDisconnectHint")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={() => void save("disconnect")}>{t("botsConfigureRemoveBtn")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function TeamsConnectDialog({ orgId, botName, connection, onClose, onStatus }: {
  orgId: string; botName: string; connection: TeamsConnection; onClose(): void; onStatus(next: TeamsConnection): void;
}) {
  const { t } = useLocale();
  const [prepared, setPrepared] = React.useState<ReturnType<typeof parseTeamsBindCode>>(null);
  const [error, setError] = React.useState<TranslationKey>();
  const [attempt, setAttempt] = React.useState(0);
  const [now, setNow] = React.useState(Date.now);
  const report = React.useEffectEvent(onStatus);

  React.useEffect(() => {
    let cancelled = false;
    let reading = false;
    let issued: "pending" | "ready" | "failed" = "pending";
    // Check for an existing connection before issuing one code per open or explicit refresh.
    async function poll() {
      if (reading) return;
      reading = true;
      const result = await readTeamsConnection(orgId);
      if (cancelled) return;
      const next = result.status === 200 ? parseTeamsConnection(result.body) : null;
      if (!next) {
        setError(errorCopyKey(result.body.error ?? { status: result.status }));
      } else if (next.connected || !next.canManage || !next.configured) {
        report(next);
      } else if (issued === "pending") {
        const response = await issueTeamsBindCode(orgId);
        if (cancelled) return;
        const code = response.status === 200 ? parseTeamsBindCode(response.body) : null;
        issued = code ? "ready" : "failed";
        if (code) {
          setNow(Date.now());
          setPrepared(code);
          setError(undefined);
        } else setError(errorCopyKey(response.body.error ?? { status: response.status }));
      } else if (issued === "ready") setError(undefined);
      reading = false;
    }
    const check = () => void poll();
    const timer = setInterval(check, 2_500);
    window.addEventListener("focus", check);
    check();
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [orgId, attempt]);

  React.useEffect(() => {
    if (!prepared) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [prepared]);

  const expired = prepared && Date.parse(prepared.expiresAt) <= now;
  const { storeInstallUrl, manifestUrl } = connection;
  return (
    <Dialog open onOpenChange={value => { if (!value) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <ChannelLogo id="teams" className="size-6" />{t("teamsConnect")}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p>{t(storeInstallUrl ? "teamsInstallStore" : "teamsInstallZip", { name: botName })}</p>
          {storeInstallUrl ? (
            <a href={storeInstallUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "sm" })}>{t("teamsStore")}</a>
          ) : manifestUrl ? (
            <a href={manifestUrl} download className={buttonVariants({ size: "sm" })}>{t("teamsDownload")} (.zip)</a>
          ) : null}
        </div>
        <div className="space-y-2 text-sm">
          <p>{t("teamsSendCode", { name: botName })}</p>
          {expired ? <p className="text-muted-foreground">{t("imessageCodeExpired")}</p> : null}
          {error ? <p role="alert" className="text-destructive">{t(error)}</p> : null}
          {expired || (error && !prepared) ? (
            <Button size="sm" variant="outline" onClick={() => { setError(undefined); setPrepared(null); setAttempt(value => value + 1); }}>
              {t(expired ? "teamsRefreshCode" : "retry")}
            </Button>
          ) : prepared ? (
            <>
              <CopyField value={prepared.code} hint={t("teamsPrivateCode")} copyLabel={t("imessageCopyCode")}
                copiedLabel={t("imessageCodeCopied")} failedLabel={t("imessageCopyFailed")} />
              <LinkWaiting label={t("teamsWaiting")} countdown={qrCountdown(prepared.expiresAt, now)} />
            </>
          ) : <p role="status" className="text-muted-foreground">{t("imessagePreparing")}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
