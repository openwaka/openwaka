"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { CHANNEL_NAMES, ChannelConnected } from "@/components/channel-card";
import { DisconnectButton } from "@/components/disconnect-button";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { SettingRow, SettingsSection, settingsPanel } from "@/components/settings-panel";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { sendJson } from "@/lib/api/real-client";
import { connectedOn } from "@/lib/channel-view";
import { useLocale } from "@/lib/i18n";
import { useDemo } from "@/lib/state";
import { useTeamConnection } from "@/lib/use-team-connection";

type TeamChannel = "slack" | "teams";
type Connection = { connected: boolean; canManage: boolean; connectedAt: string | null; createdBy: string | null };

export type ChannelSettingsProps<T> = { orgId: string; connection: T; update(change: Partial<T>): void; retry(): void };

/**
 * The page Manage opens for a team chat app, the same for all of them: back link, the app's name, then its sections in
 * this order: Connection (`ConnectionSection`), Access, Channels. `Sections` renders only for an admin of a team that
 * has the app connected; everyone else gets a line that says why not.
 */
export function ChannelSettingsPage<T extends Connection>({ id, read, parse, notice, Sections }: {
  id: TeamChannel;
  read: Parameters<typeof useTeamConnection<T>>[1];
  parse: Parameters<typeof useTeamConnection<T>>[2];
  notice?: React.ReactNode;
  Sections: React.ComponentType<ChannelSettingsProps<T>>;
}) {
  const { organizationId, canManageOrg } = useDemo();
  const { t } = useLocale();
  const { connection, loadError, retry, update } = useTeamConnection(canManageOrg ? organizationId : null, read, parse);
  return (
    <div className="mx-auto w-full max-w-[896px] space-y-8">
      <div className="space-y-3">
        <Link href="/channels"
          className="inline-flex items-center gap-1.5 text-2sm font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground">
          <ArrowLeft className="size-3.5" aria-hidden />
          <span>{t("botsTitle")}</span>
        </Link>
        <PageHeader title={CHANNEL_NAMES[id]} />
      </div>
      {notice}
      {organizationId && (!canManageOrg || connection?.canManage === false) ? <Unavailable text={t("chatAppAdminOnly")} />
        : loadError ? <PageLoadError message={t(loadError)} onRetry={retry} />
        : !organizationId || !connection ? <SettingsSkeleton />
        : !connection.connected ? <Unavailable text={t("chatAppNotConnected", { app: CHANNEL_NAMES[id] })} />
        : <Sections key={organizationId} orgId={organizationId} connection={connection} update={update} retry={retry} />}
    </div>
  );
}

function Unavailable({ text }: { text: string }) {
  const { t } = useLocale();
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-6">
      <p className="text-md font-medium text-foreground">{text}</p>
      <Link href="/channels" className={buttonVariants({ variant: "outline", size: "sm" })}>{t("chatAppBack")}</Link>
    </section>
  );
}

/** What is connected, since when and by whom, with Disconnect. `action` goes before it; `children` are more rows about the app itself. */
export function ConnectionSection({ id, name, connection, detail, action, disconnectHint, disconnect, children }: {
  id: TeamChannel;
  name: string;
  connection: Connection;
  detail?: React.ReactNode;
  action?: React.ReactNode;
  disconnectHint: string;
  disconnect(): ReturnType<typeof sendJson>;
  children?: React.ReactNode;
}) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const facts = [connectedOn(connection.connectedAt, locale), connection.createdBy && t("chatAppConnectedBy", { name: connection.createdBy })];
  return (
    <SettingsSection title={t("chatAppConnection")}>
      <div className={settingsPanel}>
        <SettingRow control="button" label={name} hint={(
          <>
            <ChannelConnected detail={facts.filter(Boolean).join(" · ")} />
            {detail}
          </>
        )}>
          <div className="flex flex-wrap justify-end gap-2">
            {action}
            <DisconnectButton app={CHANNEL_NAMES[id]} hint={disconnectHint} request={disconnect} onDisconnected={() => router.push("/channels")} />
          </div>
        </SettingRow>
        {children}
      </div>
    </SettingsSection>
  );
}

/** Panels where the sections will be: the connection, then a few rows. */
function SettingsSkeleton() {
  return (
    <div aria-hidden className="space-y-8">
      {[1, 3].map((rows) => (
        <div key={rows} className="space-y-3">
          <Skeleton className="h-5 w-32" />
          <div className={settingsPanel}>
            {Array.from({ length: rows }, (_, index) => (
              <div key={index} className="flex min-h-16 items-center justify-between gap-6 px-5 py-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-56 max-w-full" />
                  <Skeleton className="h-3 w-80 max-w-full" />
                </div>
                <Skeleton className="h-5 w-8 rounded-full" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
