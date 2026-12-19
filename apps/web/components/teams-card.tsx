"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChannelCard, ChannelConnected } from "@/components/channel-card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { disconnectTeamsConnection } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { parseTeamsConnection, type TeamsConnection } from "@/lib/teams-connection-view";

type Props = {
  orgId: string;
  since: string;
  connection?: TeamsConnection;
  loadError?: TranslationKey;
  retry(): void;
  update(next: TeamsConnection): void;
};

function loginError(result: string | null): TranslationKey | undefined {
  if (!result || result === "connected") return;
  if (result === "conflict") return "teamsConflict";
  if (result === "admin_required" || result === "forbidden") return "teamsAdminRequired";
  if (result === "denied") return "teamsCancelled";
  return "teamsLoginFailed";
}

export function TeamsCard({ orgId, since, connection, loadError, retry, update }: Props) {
  const { t } = useLocale();
  const router = useRouter();
  const result = useSearchParams().get("teams");
  const [error, setError] = React.useState(() => loginError(result));
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const base = "/api/orgs/" + encodeURIComponent(orgId) + "/channels/teams";
  React.useEffect(() => {
    if (result !== null) router.replace("/channels", { scroll: false });
  }, [result, router]);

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
                <p>{t(configured ? (canManage ? "teamsSetupOnly" : "teamsNoChat") : "teamsDisabled")}</p>
              </>
            ) : configured ? <p>{t(canManage ? "teamsAdminRequired" : "teamsAskAdmin")}</p> : null}
            {error ? <p role="alert" className="text-destructive">{t(error)}</p> : null}
          </div>
        }
        action={!canManage ? null : connected ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirming(true)}>
            {t("botsConfigureRemoveBtn")}
          </Button>
        ) : configured ? (
          <form method="post" action={base + "/install"}>
            <Button type="submit" variant="outline" size="sm">{t("teamsConnect")}</Button>
          </form>
        ) : null}
        footer={canManage && connected && configured ? (
          <a href={base + "/manifest"} download className="text-[13px] underline underline-offset-2">{t("teamsDownload")}</a>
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
