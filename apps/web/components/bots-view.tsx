"use client";

import * as React from "react";
import { SlackChannelOnboardingDialog } from "@/components/slack-channel-onboarding-dialog";
import Link from "next/link";
import { X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { cn } from "cn";
import { errorCopyKey } from "@/lib/error-copy";

import { ChannelConnectButton, ChannelLoads, ChannelRow, UnconfiguredChannelCard } from "@/components/channel-card";
import { CopyAdminLink, useTeamAdmin } from "@/components/ask-admin";
import { ChannelLogo } from "@/components/brand-icons";
import { TeamsCard, TeamsNotice } from "@/components/teams-card";
import { parseTeamsConnection, teamsLoginError } from "@/lib/teams-connection-view";
import { TelegramLinkRow } from "@/components/telegram-link-row";
import { EmailLinkRow } from "@/components/email-link-row";
import { ImessageLinkRow } from "@/components/imessage-link-row";
import { WhatsappLinkDialog } from "@/components/whatsapp-link-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { ChannelsStaleBanner } from "@/components/channels-stale-banner";
import { PageHeader } from "@/components/page-header";
import { SettingsSection, settingsPanel } from "@/components/settings-panel";
import { connectedOn, type ChannelView } from "@/lib/channel-view";
import { readTeamsConnection, readSlackConnection } from "@/lib/api/real-client";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { parseSlackConnection, slackResultNotice, type SlackConnection, type SlackResultNotice } from "@/lib/slack-connection-view";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { rememberSlackStart, useSlackNotice, useSlackReturn } from "@/lib/analytics/slack-interactions";
import { rememberSetupDestination } from "@/lib/setup-destination";
import { useDemo } from "@/lib/state";
import { teamsAiNotice } from "@/lib/teams-ai";
import { useTeamConnection } from "@/lib/use-team-connection";
import { useWorkbenchOrg } from "@/components/workbench-state";

export function BotsView({ showWhatsappRegions, aiReadiness, whatsappConfigured, telegramConfigured, imessageConfigured, emailConfigured }: {
  whatsappConfigured: boolean;
  telegramConfigured: boolean;
  imessageConfigured: boolean;
  emailConfigured: boolean;
  showWhatsappRegions: boolean;
  aiReadiness: { model: string; endpoint: boolean; error: "payment_required" | "model_unavailable" | null };
}) {
  const { canManageOrg, channelViews, channelsReady, organizationId, syncError, reloadWorkbench } = useDemo();
  const { locale, t } = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const connect = searchParams.get("connect");
  const installSlack = searchParams.get("install") === "slack";
  // "?slack=<result>" is where Slack's "Add to Slack" flow comes back to: shown once, then dropped from the address.
  const teamsResult = searchParams.get("teams");
  const [teamsNotice, setTeamsNotice] = React.useState(() => teamsLoginError(teamsResult));
  React.useEffect(() => {
    if (teamsResult !== null) router.replace("/channels", { scroll: false });
  }, [teamsResult, router]);
  const slackResult = searchParams.get("slack");
  const [showPicker, setShowPicker] = React.useState(slackResult === "connected");
  const [slackNotice, setSlackNotice] = React.useState(() => slackResultNotice(slackResult));
  // An admin who still has setup's required steps to do goes on to the next one instead, and sees only the team chat apps
  // here: a personal one would be a way around the steps. A link that opens a personal app's dialog waits until then.
  const { setupRequired } = useWorkbenchOrg();
  React.useEffect(() => {
    if (slackResult !== null) router.replace(slackResult === "connected" && setupRequired ? "/setup?slack=connected" : "/channels", { scroll: false });
  }, [slackResult, setupRequired, router]);
  const slack = useTeamConnection(organizationId, readSlackConnection, parseSlackConnection);
  useSlackReturn("channels", organizationId, slackResult !== null, slack.connection?.connected);
  const teams = useTeamConnection(organizationId, readTeamsConnection, parseTeamsConnection);
  // A deployment without a Slack app lists Slack under "Not set up", like an unconfigured WhatsApp or Telegram.
  const slackNotSetUp = slack.connection?.configured === false;
  const [dialogOpen, setDialogOpen] = React.useState(false);
  // "?connect=whatsapp" opens the dialog once, then the parameter is dropped from the address.
  const [connectHandled, setConnectHandled] = React.useState(false);
  const connectRequested = connect === "whatsapp" && !setupRequired && (!whatsappConfigured || channelsReady) && Boolean(organizationId);
  if (connectRequested && !connectHandled) {
    setConnectHandled(true);
    setDialogOpen(true);
  }
  React.useEffect(() => {
    if (connectRequested) router.replace("/channels", { scroll: false });
  }, [connectRequested, router]);
  // "?connect=telegram" and "?connect=imessage" open that app's link dialog once its card loads.
  const [connectApp] = React.useState(() => (connect === "telegram" || connect === "imessage" ? connect : null));
  React.useEffect(() => {
    if (setupRequired && connect) {
      rememberSetupDestination(`/channels?${new URLSearchParams({ connect })}`);
      router.replace("/setup");
    } else if (connect === "telegram" || connect === "imessage") router.replace("/channels", { scroll: false });
  }, [setupRequired, connect, router]);

  const whatsapp = channelViews.find((view) => view.platform === "whatsapp") ?? null;
  const unconfiguredSlack = slackNotSetUp ? <UnconfiguredChannelCard id="slack" admin={canManageOrg} setupHint={t("slackSetupAdmin")} /> : null;
  const teamsOffered = teams.connection?.connected || teams.connection?.configured || teams.loadError;
  const teamApps = (
    <ChatAppGroup
      title={t("chatAppsTeam")}
      hint={(
        <>
          <p>{t("chatAppsTeamHint")}</p>
          {/* What Teams needs someone to read before connecting it or chatting there. Admins find the AI notice behind Manage. */}
          {!teams.connection?.configured ? null
            : teams.connection.canManage ? (teams.connection.connected ? null : <p>{t("teamsAdminRequired")}</p>)
            : teams.connection.connected ? <p>{teamsAiNotice[locale]}</p> : null}
        </>
      )}
    >
      {!organizationId || (!slack.connection && !slack.loadError) ? (
        <ChannelRow id="slack" state={{ is: "loading" }} />
      ) : slackNotSetUp ? (installSlack ? unconfiguredSlack : null) : (
        <SlackCard orgId={organizationId} install={installSlack} {...slack} />
      )}
      {organizationId && teamsOffered ? <TeamsCard orgId={organizationId} {...teams} /> : null}
    </ChatAppGroup>
  );

  return (
    <div className="w-full space-y-8">
      <PageHeader title={t("botsTitle")} />
      <ChannelsStaleBanner />
      {aiReadiness.error ? (
        <div role="status" className="space-y-1 rounded-xl border border-border bg-card px-4 py-3 text-sm">
          <p className="font-medium">{t("aiNotReady")}</p>
          <p className="text-muted-foreground">{t(aiReadiness.error === "payment_required" ? "aiAddPaymentMethod" : aiReadiness.endpoint ? "aiPickModelEndpoint" : "aiPickModel", { model: aiReadiness.model })}</p>
        </div>
      ) : null}
      {showPicker && !setupRequired && canManageOrg && organizationId && slack.connection?.connected && slack.connection.canManage && (
        <SlackChannelOnboardingDialog surface="channels" key={organizationId} orgId={organizationId} workspace={slack.connection.workspaceName ?? "Slack"}
          onClose={() => setShowPicker(false)} />
      )}
      {teamsNotice ? <TeamsNotice notice={teamsNotice} onDismiss={() => setTeamsNotice(undefined)} /> : null}
      {slackNotice ? (
        <SlackNotice notice={slackNotice} orgId={organizationId} setupRequired={setupRequired}
          retryUrl={slack.connection?.canManage ? slack.connection.installUrl : null} onDismiss={() => setSlackNotice(null)} />
      ) : null}
      <ChannelLoads>
        {installSlack ? teamApps : null}

        {setupRequired ? null : (
          <ChatAppGroup title={t("chatAppsPersonal")} hint={t("chatAppsPersonalHint")}>
            {whatsappConfigured ? (
              !channelsReady || !whatsapp ? (
                <ChannelRow id="whatsapp" state={syncError ? { is: "error", error: errorCopyKey(syncError), onRetry: reloadWorkbench } : { is: "loading" }} />
              ) : (
                <WhatsappCard view={whatsapp} onOpen={() => setDialogOpen(true)} />
              )
            ) : null}
            {telegramConfigured ? (
              organizationId ? <TelegramLinkRow key={`telegram:${organizationId}`} orgId={organizationId} openOnLoad={connectApp === "telegram"} /> : <ChannelRow id="telegram" state={{ is: "loading" }} />
            ) : null}
            {imessageConfigured ? (
              organizationId ? <ImessageLinkRow key={`imessage:${organizationId}`} orgId={organizationId} openOnLoad={connectApp === "imessage"} /> : <ChannelRow id="imessage" state={{ is: "loading" }} />
            ) : null}
            {emailConfigured && organizationId ? <EmailLinkRow key={`email:${organizationId}`} orgId={organizationId} /> : null}
          </ChatAppGroup>
        )}
        {installSlack ? null : teamApps}
        {setupRequired ? null : (
          <ChatAppGroup title={t("chatAppsNotSetUp")}>
            {!whatsappConfigured ? <UnconfiguredChannelCard id="whatsapp" admin={canManageOrg} setupHint={t("whatsappSetupAdmin")} /> : null}
            {!telegramConfigured ? <UnconfiguredChannelCard id="telegram" admin={canManageOrg} setupHint={t("telegramSetupAdmin")} /> : null}
            {!imessageConfigured ? <UnconfiguredChannelCard id="imessage" admin={canManageOrg} setupHint={t("imessageSetupAdmin")} /> : null}
            {installSlack ? null : unconfiguredSlack}
          </ChatAppGroup>
        )}
      </ChannelLoads>

      {dialogOpen && organizationId ? (
        <WhatsappLinkDialog configured={whatsappConfigured} linked={whatsapp?.phase === "connected"} showRegions={showWhatsappRegions}
          key={organizationId} orgId={organizationId} onClose={() => setDialogOpen(false)} />
      ) : null}
    </div>
  );
}

/** One group of chat apps: a heading, lines under it, and the apps in one panel. Hidden when it has no apps. */
function ChatAppGroup({ children, ...section }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  if (!React.Children.toArray(children).length) return null;
  return <SettingsSection {...section}><div className={settingsPanel}>{children}</div></SettingsSection>;
}

function WhatsappCard({ view, onOpen }: { view: ChannelView; onOpen(): void }) {
  const { locale } = useLocale();
  return (
    <ChannelRow id="whatsapp" state={view.phase === "connected"
      ? { is: "connected", detail: connectedOn(view.since, locale), openUrl: view.openUrl, manage: onOpen }
      : { is: "disconnected", connect: <ChannelConnectButton onClick={onOpen} /> }} />
  );
}

/**
 * Slack on a deployment that has a Slack app. "Add to Slack" leaves for Slack and comes back with `?slack=<result>`.
 * `install`: the admin came to add Waka to Slack, so that is the main button, also for a workspace to connect again.
 */
function SlackCard({ orgId, install, connection: slack, loadError, retry }: {
  orgId: string; install: boolean; connection?: SlackConnection; loadError?: TranslationKey; retry(): void;
}) {
  const { t, locale } = useLocale();
  const admin = useTeamAdmin(slack && !slack.connected && !slack.canManage ? orgId : null);
  if (!slack) return <ChannelRow id="slack" state={{ is: "error", error: loadError ?? "errorGeneric", onRetry: retry }} />;
  const { connected, canManage, installUrl, workspaceName, connectedAt, openUrl } = slack;
  // A full-page navigation: the install route redirects to Slack's approval page, which redirects back here.
  const add = canManage && installUrl ? (
    <a href={installUrl} onClick={() => rememberSlackStart(orgId, "channels")} className={cn(buttonVariants({ variant: install ? "default" : "outline", size: "sm" }))}>
      <ChannelLogo id="slack" className="size-4" />
      {t(connected ? "slackReconnect" : "slackAddToSlack")}
    </a>
  ) : null;
  return (
    <ChannelRow id="slack" state={connected ? {
      is: "connected",
      label: workspaceName ? t("slackConnectedTo", { workspace: workspaceName }) : undefined,
      detail: connectedOn(connectedAt, locale),
      openUrl,
      onOpenChat: () => trackProductEvent("waka_channel_opened", { org_id: orgId, channel: "slack", surface: "channels" }),
      manage: canManage ? "/channels/slack" : undefined,
      reconnect: install ? add : null,
    } : { is: "disconnected", note: add ? undefined : t("slackAskAdmin", { admin }), connect: add ?? <CopyAdminLink orgId={orgId} path="/channels" /> }} />
  );
}

/**
 * Only a successful install gets the next steps. Keep OAuth failures actionable and dismissible. On the setup page Web chat
 * is no way on: connecting the app is the step at hand.
 */
export function SlackNotice({ notice, onDismiss, orgId, retryUrl, setupRequired, surface = "channels" }: {
  notice: SlackResultNotice; onDismiss: () => void; orgId?: string | null; retryUrl?: string | null; setupRequired?: boolean; surface?: "channels" | "setup";
}) {
  const track = useSlackNotice(surface, notice.result, orgId);
  const { t } = useLocale();
  return (
    <div
      role={notice.ok ? "status" : "alert"}
      className="flex items-start gap-3 rounded-xl border border-border bg-card py-1.5 pr-1.5 pl-4 text-sm"
    >
      <ChannelLogo id="slack" className="mt-2 size-4 shrink-0" />
      <div className="min-w-0 flex-1 py-1.5">
        {notice.ok ? (
          <>
            <h2 className="font-medium"><span className="text-success">{t(notice.key)}</span> {t("slackNextSteps")}</h2>
            <ol className="mt-2 list-decimal space-y-1 pl-4 text-muted-foreground">
              <li>{t("slackNextDm")}</li>
              <li>{t("slackNextChannel")}</li>
              <li><Link href="/connector" className="text-foreground underline underline-offset-2">{t("slackNextTools")}</Link></li>
              <li>{t("slackNextHelp")}</li>
            </ol>
          </>
        ) : (
          <>
            <p className="text-destructive">{t(notice.key)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 empty:hidden">
              {retryUrl && (
                <a href={retryUrl} className="font-medium text-primary hover:underline" onClick={() => {
                  track("retry");
                  if (orgId) rememberSlackStart(orgId, surface);
                }}>{t("retry")}</a>
              )}
              {!setupRequired && surface === "channels" && (
                <Link href="/chat" className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  onClick={() => track("use_web")}>{t("slackUseWeb")}</Link>
              )}
            </div>
          </>
        )}
      </div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={t("close")} onClick={() => { track("dismiss"); onDismiss(); }}>
        <X aria-hidden />
      </Button>
    </div>
  );
}
