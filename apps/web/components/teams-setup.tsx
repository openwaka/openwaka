"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { ArrowUpRight } from "lucide-react";

import { CopyAdminLink, useTeamAdmin } from "@/components/ask-admin";
import { ChannelConnected } from "@/components/channel-card";
import { TeamsAppLink } from "@/components/teams-card";
import { TeamsInstallForEveryone, TeamsInstallSteps } from "@/components/teams-install-steps";
import { Button, buttonVariants } from "@/components/ui/button";
import { readTeamsConnection } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { SetupProgress } from "@/lib/setup-progress";
import { parseTeamsConnection, teamsLoginError, teamsSetupStage, type TeamsConnection } from "@/lib/teams-connection-view";
import { cn } from "@/lib/utils";

/**
 * Teams inside setup's first step, which linking the organization completes. The installation is only shown here. It is
 * read again with every setup refresh (`progress`) and every 5 seconds until Teams reports the app.
 */
export function TeamsSetup({ orgId, progress, onAction }: { orgId: string; progress: SetupProgress; onAction(): void }) {
  const { t } = useLocale();
  const signInError = teamsLoginError(useSearchParams().get("teams"));
  const [connection, setConnection] = React.useState<TeamsConnection>();
  const [error, setError] = React.useState<TranslationKey>();
  const [tick, setTick] = React.useState(0);
  const stage = connection && teamsSetupStage(connection);
  const admin = useTeamAdmin(stage === "ask" ? orgId : null);

  React.useEffect(() => {
    let cancelled = false;
    void readTeamsConnection(orgId).then((result) => {
      if (cancelled) return;
      const next = result.status === 200 ? parseTeamsConnection(result.body) : null;
      if (next) setConnection(next);
      setError(next ? undefined : errorCopyKey(result.status === 200 ? "invalid_response" : result.body.error ?? { status: result.status }));
    });
    return () => { cancelled = true; };
  }, [orgId, progress, tick]);

  React.useEffect(() => {
    if (stage !== "install") return;
    const timer = window.setInterval(() => setTick((count) => count + 1), 5_000);
    return () => window.clearInterval(timer);
  }, [stage]);

  if (!connection) return error ? <p role="alert" className="text-[13px] text-destructive">{t(error)}</p> : null;

  const openTeams = (variant: "default" | "outline") => connection.chatUrl ? (
    <a href={connection.chatUrl} target="_blank" rel="noopener noreferrer" onClick={onAction} className={buttonVariants({ size: "sm", variant })}>
      {t("teamsOpen")}<ArrowUpRight aria-hidden data-icon="inline-end" />
    </a>
  ) : null;

  if (stage === "ask") return (
    <div className="space-y-2.5 text-[13px]">
      <p className="text-muted-foreground">{t("teamsAskAdmin", { admin })}</p>
      <CopyAdminLink orgId={orgId} path="/channels" />
    </div>
  );
  if (stage === "connect") return (
    <div className="space-y-2.5 text-[13px]">
      <p className="text-muted-foreground">{t("teamsAdminRequired")}</p>
      {signInError ? <p role="alert" className="text-destructive">{t(signInError)}</p> : null}
      <form method="post" action={`/api/orgs/${encodeURIComponent(orgId)}/channels/teams/install?from=setup`} onSubmit={onAction}>
        <Button type="submit" size="sm">{t("teamsConnect")}</Button>
      </form>
    </div>
  );
  if (stage === "installed") return (
    <div className="space-y-2.5 text-[13px]">
      <div>
        <ChannelConnected label={t("teamsInstalled")} />
        {connection.canManage ? <p className="text-muted-foreground">{t("teamsInstalledHint")}</p> : null}
      </div>
      {openTeams("default")}
      {connection.canManage ? <TeamsInstallForEveryone className="border-t border-border pt-3" /> : null}
    </div>
  );
  if (connection.canManage && !connection.storeUrl) return (
    <div className="space-y-4">
      <div className="text-[13px]"><ChannelConnected label={t("teamsLinked")} /></div>
      <TeamsInstallSteps orgId={orgId} onDownload={onAction} />
      {openTeams("outline")}
    </div>
  );
  return (
    <div className="space-y-3 text-[13px]">
      <ChannelConnected label={t("teamsLinked")} />
      {connection.canManage ? <TeamsAppLink orgId={orgId} storeUrl={connection.storeUrl} onClick={onAction} className={buttonVariants({ size: "sm" })} /> : null}
      <div className={cn("space-y-2.5", connection.canManage && "border-t border-border pt-3")}>
        <p role="status" className="text-muted-foreground"><span className="font-medium text-foreground">{t("teamsWaiting")}</span> {t("teamsWaitingHint")}</p>
        {openTeams("outline")}
      </div>
    </div>
  );
}
