"use client";

import * as React from "react";
import Link from "next/link";
import { ChannelCard, ChannelConnected } from "@/components/channel-card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { disableTeamsFileReading, disconnectTeamsConnection, updateTeamsAccess } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { teamsAiNotice } from "@/lib/teams-ai";
import { parseTeamsConnection, type TeamsConnection } from "@/lib/teams-connection-view";

type Props = {
  orgId: string;
  since: string;
  connection?: TeamsConnection;
  loadError?: TranslationKey;
  retry(): void;
  update(next: TeamsConnection): void;
};

/** Where to get the app: the Teams Store listing once there is one, else the package a Teams admin uploads. */
export function TeamsAppLink({ orgId, storeUrl, className, onClick }: { orgId: string; storeUrl: string | null; className?: string; onClick?(): void }) {
  const { t } = useLocale();
  return storeUrl
    ? <a href={storeUrl} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>{t("teamsStore")}</a>
    : <a href={"/api/orgs/" + encodeURIComponent(orgId) + "/channels/teams/manifest"} download className={className} onClick={onClick}>{t("teamsDownload")}</a>;
}

export function TeamsCard({ orgId, since, connection, loadError, retry, update }: Props) {
  const { t, locale } = useLocale();
  const [error, setError] = React.useState<TranslationKey>();
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const base = "/api/orgs/" + encodeURIComponent(orgId) + "/channels/teams";

  async function saveAccess(access: Parameters<typeof updateTeamsAccess>[2]) {
    if (busy || !connection?.canManage || !connection.connectionId) return;
    setBusy(true);
    setError(undefined);
    const response = await updateTeamsAccess(orgId, connection.connectionId, access);
    setBusy(false);
    if (response.status === 409) return retry();
    const next = response.status === 200 ? parseTeamsConnection(response.body) : null;
    if (next) update(next);
    else setError(errorCopyKey(response.body.error ?? { status: response.status }));
  }

  async function disableFileReading() {
    if (busy || !connection?.canManage || !connection.connectionId) return;
    setBusy(true);
    setError(undefined);
    const response = await disableTeamsFileReading(orgId, connection.connectionId);
    setBusy(false);
    if (response.status === 204 || response.status === 409) return retry();
    setError(errorCopyKey(response.body.error ?? { status: response.status }));
  }

  async function disconnect() {
    if (busy || !connection?.canManage || !connection.connectionId) return;
    setBusy(true);
    setError(undefined);
    const response = await disconnectTeamsConnection(orgId, connection.connectionId);
    setBusy(false);
    setConfirming(false);
    if (response.status === 409) return retry();
    const next = response.status === 200 ? parseTeamsConnection(response.body) : null;
    if (next) update(next);
    else setError(errorCopyKey(response.body.error ?? { status: response.status }));
  }

  if (!connection) return loadError ? (
    <ChannelCard id="teams" status={<p role="alert">{t(loadError)}</p>}
      action={<Button variant="outline" size="sm" onClick={retry}>{t("retry")}</Button>} />
  ) : null;

  const { connected, configured, canManage, tenantId, createdBy } = connection;
  if (!configured && !connected && !error) return null;
  return (
    <>
      <ChannelCard id="teams"
        status={
          <div className="space-y-1 break-words">
            {connected ? (
              <>
                <ChannelConnected label={t("teamsLinked")} detail={since} />
                {tenantId ? <p className="break-all">{t("teamsTenant", { id: tenantId })}</p> : null}
                {createdBy ? <p>{t("teamsLinkedBy", { name: createdBy })}</p> : null}
                <p>{t(configured ? (canManage && !connection.storeUrl ? "teamsInstallHint" : "teamsChatHint") : "teamsDisabled")}</p>
              </>
            ) : configured ? <p>{t(canManage ? "teamsAdminRequired" : "teamsAskAdmin")}</p> : null}
            {configured && <p>{teamsAiNotice[locale]}</p>}
            {error ? <p role="alert" className="text-destructive">{t(error)}</p> : null}
          </div>
        }
        action={!canManage ? null : connected ? (
          <>
            {configured ? (
              <Link href="/channels/teams" className={buttonVariants({ variant: "outline", size: "sm" })}>{t("teamsSettings")}</Link>
            ) : null}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirming(true)}>
              {t("botsConfigureRemoveBtn")}
            </Button>
          </>
        ) : configured ? (
          <form method="post" action={base + "/install"}>
            <Button type="submit" variant="outline" size="sm">{t("teamsConnect")}</Button>
          </form>
        ) : null}
        footer={canManage && connected ? (
          <div className="space-y-3">
            {configured ? (
              <TeamsAppLink orgId={orgId} storeUrl={connection.storeUrl} className="text-[13px] underline underline-offset-2" />
            ) : null}
            {configured && connection.connectionId ? (
              <div className="space-y-2 border-t border-border pt-3 text-[13px]">
                <div className="flex items-center gap-2">
                  <Switch id="teams-auto-join" checked={connection.allowAutoJoin} disabled={busy}
                    aria-describedby="teams-auto-join-hint" onCheckedChange={allowAutoJoin => void saveAccess({ allowAutoJoin })} />
                  <label htmlFor="teams-auto-join" className="font-medium">{t("teamsAutoJoin")}</label>
                </div>
                <p id="teams-auto-join-hint" className="text-muted-foreground">
                  {t(connection.allowAutoJoin ? "teamsAutoJoinOn" : "teamsAutoJoinOff")}
                </p>
              </div>
            ) : null}
            {connection.externalRooms && connection.connectionId ? (
              <div className="space-y-2 border-t border-border pt-3 text-[13px]">
                <div className="flex items-center gap-2">
                  <Switch id="teams-external-connections" checked={connection.allowExternalConnections} disabled={busy}
                    aria-describedby="teams-external-connections-hint"
                    onCheckedChange={allowExternalConnections => void saveAccess({ allowExternalConnections })} />
                  <label htmlFor="teams-external-connections" className="font-medium">{t("teamsExternalConnections")}</label>
                </div>
                <p id="teams-external-connections-hint" className="text-muted-foreground">{t("teamsExternalConnectionsHint")}</p>
              </div>
            ) : null}
            {connection.connectionId && (connection.fileReadConfigured || connection.fileReadEnabled) ? (
              <div className="space-y-2 border-t border-border pt-3 text-[13px]">
                <p className="font-medium">{t(connection.fileReadEnabled ? "teamsFileReadOn" : "teamsFileReadOff")}</p>
                <p className="text-muted-foreground">{t("teamsFileReadScope")}</p>
                <p className="text-muted-foreground">{t("teamsFileReadFallback")}</p>
                {connection.fileReadEnabled ? (
                  <>
                    <p className="text-muted-foreground">{t("teamsFileReadRevoke")}</p>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void disableFileReading()}>
                      {t("teamsFileReadDisable")}
                    </Button>
                  </>
                ) : (
                  <form method="post" action="/api/teams/files/consent">
                    <input type="hidden" name="orgId" value={orgId} />
                    <input type="hidden" name="connectionId" value={connection.connectionId} />
                    <Button type="submit" variant="outline" size="sm" disabled={busy}>{t("teamsFileReadEnable")}</Button>
                  </form>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      />
      {connected && canManage ? (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("teamsDisconnectTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("teamsDisconnectHint")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
              <AlertDialogAction disabled={busy} onClick={() => void disconnect()}>{t("botsConfigureRemoveBtn")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}
