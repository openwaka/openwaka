"use client";

import { X } from "lucide-react";

import { CopyAdminLink, useTeamAdmin } from "@/components/ask-admin";
import { ChannelLogo } from "@/components/brand-icons";
import { ChannelConnectButton, ChannelRow } from "@/components/channel-card";
import { Button } from "@/components/ui/button";
import { connectedOn } from "@/lib/channel-view";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { TeamsConnection } from "@/lib/teams-connection-view";

/** Where to get the app: the Teams Store listing once there is one, else the package a Teams admin uploads. */
export function TeamsAppLink({ orgId, storeUrl, className, onClick }: { orgId: string; storeUrl: string | null; className?: string; onClick?(): void }) {
  const { t } = useLocale();
  return storeUrl
    ? <a href={storeUrl} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>{t("teamsStore")}</a>
    : <a href={"/api/orgs/" + encodeURIComponent(orgId) + "/channels/teams/manifest"} download className={className} onClick={onClick}>{t("teamsDownload")}</a>;
}

/** What went wrong at Microsoft (`teamsLoginError`), shown once where the sign-in or permission review returns. */
export function TeamsNotice({ notice, onDismiss }: { notice: TranslationKey; onDismiss(): void }) {
  const { t } = useLocale();
  return (
    <div role="alert" className="flex items-center gap-3 rounded-xl border border-border bg-card p-3 text-sm">
      <ChannelLogo id="teams" className="size-4 shrink-0" />
      <p className="flex-1 text-destructive">{t(notice)}</p>
      <Button variant="ghost" size="icon-sm" aria-label={t("close")} onClick={onDismiss}>
        <X aria-hidden />
      </Button>
    </div>
  );
}

/** Teams on Chat apps, for a team that is offered it or still has a connection to remove. */
export function TeamsCard({ orgId, connection, loadError, retry }: {
  orgId: string; connection?: TeamsConnection; loadError?: TranslationKey; retry(): void;
}) {
  const { t, locale } = useLocale();
  const admin = useTeamAdmin(connection && !connection.connected && !connection.canManage ? orgId : null);
  if (!connection) return <ChannelRow id="teams" state={{ is: "error", error: loadError ?? "errorGeneric", onRetry: retry, unlisted: true }} />;
  const { configured, connected, installed, canManage, chatUrl, connectedAt } = connection;
  if (connected) return (
    <ChannelRow id="teams" state={{
      is: "connected",
      detail: !configured ? t("teamsNotOffered") : !installed ? t("teamsNotInstalled") : connectedOn(connectedAt, locale),
      openUrl: chatUrl,
      manage: canManage ? "/channels/teams" : undefined,
    }} />
  );
  return (
    <ChannelRow id="teams" state={{
      is: "disconnected",
      note: canManage ? undefined : t("teamsAskAdmin", { admin }),
      connect: canManage ? (
        <form method="post" action={"/api/orgs/" + encodeURIComponent(orgId) + "/channels/teams/install"}>
          <ChannelConnectButton />
        </form>
      ) : <CopyAdminLink orgId={orgId} path="/channels" />,
    }} />
  );
}
