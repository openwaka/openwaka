"use client";

import { rememberSlackStart, useSlackReturn } from "@/lib/analytics/slack-interactions";
import { trackProductEvent } from "@/lib/analytics/product-client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, Lock, LockOpen, Plus } from "lucide-react";

import { SlackNotice } from "@/components/bots-view";
import { ChannelLogo } from "@/components/brand-icons";
import { ImessageLinkRow } from "@/components/imessage-link-row";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { TaskChannelLogo } from "@/components/reminder-parts";
import { InvitePeopleButton } from "@/components/invite-people";
import { SlackChannelOnboardingDialog } from "@/components/slack-channel-onboarding-dialog";
import { RewardBurst, RewardSummary, StepGain } from "@/components/starter-reward";
import { TeamsSetup } from "@/components/teams-setup";
import { TelegramLinkRow } from "@/components/telegram-link-row";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { readSlackConnection } from "@/lib/api/real-client";
import { soonOnceAt } from "@/lib/api/reminder-view-model";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { listText } from "@/lib/locale";
import { takeSetupDestination } from "@/lib/setup-destination";
import { isChatApp, isTeamApp, parseSetupProgress, setupSteps, type SetupChatApp, type SetupProgress } from "@/lib/setup-progress";
import { parseSlackConnection, slackResultNotice, type SlackResultNotice } from "@/lib/slack-connection-view";
import { takeNewRewards, type StarterReward } from "@/lib/starter-rewards";
import { cn } from "@/lib/utils";
import { useDemo, type ReminderTarget } from "@/lib/state";
import { useTeamConnection } from "@/lib/use-team-connection";

const APP_NAME: Record<SetupChatApp, string> = { slack: "Slack", teams: "Microsoft Teams", telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage" };

type StepName = "app" | "tools" | "team" | "more_apps" | "first_task";

/**
 * The setup page a new team lands on: add Waka to Slack or Microsoft Teams, connect a tool, invite teammates, each with what
 * it brings. Admins can invite teammates here while the first two steps still gate the rest of the console.
 * A deployment without a team chat app starts with the one chosen at team creation (`/setup?app=<chat app or web>`).
 * Each step shows done from the team's real state (GET /api/orgs/{orgId}/setup), read again when the window regains focus.
 */
export function SetupView({ emailInvites = false }: { emailInvites?: boolean }) {
  const { organizationId } = useDemo();
  const router = useRouter();
  // Slack's approval page returns with "?slack=<result>". Once connected, first pick channels, then see the step done and
  // what it brought. Anything else is explained above the steps.
  const slackResult = useSearchParams().get("slack");
  const [picking, setPicking] = React.useState(slackResult === "connected");
  const donePicking = React.useCallback(() => setPicking(false), []);
  const [slackNotice, setSlackNotice] = React.useState(() => slackResult === "connected" ? null : slackResultNotice(slackResult));
  React.useEffect(() => {
    if (slackResult !== null) router.replace("/setup", { scroll: false });
  }, [slackResult, router]);
  return (
    <TeamSetup key={organizationId} organizationId={organizationId} emailInvites={emailInvites} picking={picking} onPicked={donePicking}
      notice={slackNotice && organizationId ? <SetupSlackNotice orgId={organizationId} notice={slackNotice} onDismiss={() => setSlackNotice(null)} /> : null} />
  );
}

/** Why the workspace is not connected, with another try that comes back here too. */
function SetupSlackNotice({ orgId, notice, onDismiss }: { orgId: string; notice: SlackResultNotice; onDismiss(): void }) {
  const { connection } = useTeamConnection(orgId, readSlackConnection, parseSlackConnection);
  const installUrl = connection?.canManage ? connection.installUrl : null;
  return <SlackNotice surface="setup" orgId={orgId} notice={notice} onDismiss={onDismiss} retryUrl={installUrl && slackSetupInstallUrl(installUrl)} />;
}

/** Adding Waka to Slack from this page returns to it. */
const slackSetupInstallUrl = (installUrl: string) => `${installUrl}?from=setup`;

/** The channel picker for the workspace just connected. Done at once if this member cannot manage a connected one. */
function SlackChannelPicker({ orgId, onDone }: { orgId: string; onDone(): void }) {
  const [workspace, setWorkspace] = React.useState<string>();
  React.useEffect(() => {
    let cancelled = false;
    void readSlackConnection(orgId).then(({ status, body }) => {
      if (cancelled) return;
      const connection = status === 200 ? parseSlackConnection(body) : null;
      if (connection?.connected && connection.canManage) setWorkspace(connection.workspaceName ?? "Slack");
      else onDone();
    });
    return () => { cancelled = true; };
  }, [orgId, onDone]);
  return workspace ? <SlackChannelOnboardingDialog surface="setup" orgId={orgId} workspace={workspace} onClose={onDone} /> : null;
}

function TeamSetup({ organizationId, emailInvites, picking, onPicked, notice }: {
  organizationId: string | null;
  emailInvites: boolean;
  picking: boolean;
  onPicked(): void;
  notice: React.ReactNode;
}) {
  const { t, locale } = useLocale();
  const router = useRouter();
  const { reloadWorkbench } = useDemo();
  const { role, setupRequired, refresh: refreshOrg } = useWorkbenchOrg();
  // Kept for the visit, so finishing the required steps shows what they opened.
  const [required] = React.useState(setupRequired);
  const locked = setupRequired;
  const search = useSearchParams();
  const chosen = search.get("app");
  const [progress, setProgress] = React.useState<SetupProgress | null>(null);
  useSlackReturn("setup", organizationId, search.has("slack"), progress?.linked.includes("slack"));
  const [fresh, setFresh] = React.useState<StarterReward["stage"][]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [trying, setTrying] = React.useState(false);

  const latestRequest = React.useRef<symbol | null>(null);
  const refresh = React.useCallback(async () => {
    if (!organizationId) return;
    const request = Symbol();
    latestRequest.current = request;
    try {
      const response = await fetch(`/api/orgs/${organizationId}/setup`, { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (request !== latestRequest.current) return;
      const next = response.ok ? parseSetupProgress(body) : null;
      if (next) {
        const added = next.rewards ? takeNewRewards(organizationId, next.rewards).map(({ stage }) => stage) : [];
        for (const stage of added) trackProductEvent("waka_starter_reward_shown", { org_id: organizationId, surface: "setup", stage });
        if (added.length > 0) setFresh((shown) => [...shown, ...added]);
        setProgress(next);
        setError(null);
      } else {
        setError(typeof body?.error === "string" ? body.error : "request_failed");
      }
    } catch {
      if (request === latestRequest.current) setError("request_failed");
    }
  }, [organizationId]);

  React.useEffect(() => {
    // The credits a finished step adds are not announced behind the channel picker.
    if (picking) return;
    const timer = window.setTimeout(() => void refresh(), 0);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      latestRequest.current = null;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh, picking]);

  // A newly linked app becomes a target for the first task: read the targets again.
  const linkedKey = progress?.linked.join(",") ?? null;
  const seenLinked = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (linkedKey === null) return;
    if (seenLinked.current !== null && seenLinked.current !== linkedKey) reloadWorkbench();
    seenLinked.current = linkedKey;
  }, [linkedKey, reloadWorkbench]);

  // Any team chat app this team is offered. Without one, the app chosen at team creation, or any of the offered ones.
  const teamApps = progress?.apps.filter(isTeamApp) ?? [];
  const ownApp = progress && teamApps.length === 0 && isChatApp(chosen) && progress.apps.includes(chosen) ? chosen : null;
  const [anyAppDone, toolsDone, teammatesDone] = progress ? setupSteps(progress) : [false, false, false];
  const appDone = progress && ownApp ? progress.linked.includes(ownApp) : anyAppDone;
  const ready = appDone && toolsDone;
  // Teams is set up on the page: at once when it is the only choice, after Microsoft sign-in, or when picked beside Slack.
  const [teamsOpen, setTeamsOpen] = React.useState(chosen === "teams" || search.has("teams"));
  const showTeams = teamApps.includes("teams") && (teamsOpen || teamApps.length === 1 || Boolean(progress?.linked.includes("teams")));

  // The rest of the console opens once the server agrees that the required steps are done.
  React.useEffect(() => {
    if (locked && ready) refreshOrg();
  }, [locked, ready, refreshOrg]);

  const completed_count = progress ? [appDone, toolsDone, teammatesDone].filter(Boolean).length : undefined;
  // The third bit belonged to a step the page no longer has; the others keep their place.
  const completed_mask = progress ? Number(appDone) | Number(toolsDone) << 1 | Number(teammatesDone) << 3 : undefined;
  const reportView = React.useEffectEvent(() => {
    trackProductEvent("waka_setup_viewed", { org_id: organizationId, required, completed_count, completed_mask });
  });
  const loaded = progress !== null;
  React.useEffect(() => {
    if (loaded) reportView();
  }, [loaded]);
  const finished = React.useRef(false);
  function stepClicked(step: StepName, app = teamApps.length === 1 ? teamApps[0]! : ownApp) {
    trackProductEvent("waka_setup_step_clicked", { org_id: organizationId, step, channel: app ?? (chosen === "web" ? "web" : "any"), completed_count });
  }
  function finish() {
    if (!finished.current) trackProductEvent("waka_setup_finished", { org_id: organizationId, completed_count, completed_mask });
    finished.current = true;
    router.push(takeSetupDestination() ?? CONSOLE_HOME);
  }

  const reward = (stage: StarterReward["stage"]) => progress?.rewards?.find((item) => item.stage === stage);
  const moreApps = progress && teamApps.length > 0 ? progress.apps.filter((item) => !isTeamApp(item)) : [];
  const listApps = (apps: SetupChatApp[]) => listText(apps.map((item) => APP_NAME[item]), locale, "disjunction");
  const appStage = teamApps.length > 0 ? "slack" : "chat_app";

  return (
    <div className="mx-auto w-full max-w-[720px] space-y-6">
      <PageHeader title={t("setupTitle")} />
      {notice}
      {picking && organizationId ? <SlackChannelPicker orgId={organizationId} onDone={onPicked} /> : null}
      {error && !progress ? <PageLoadError message={t(errorCopyKey(error))} onRetry={() => void refresh()} /> : null}
      {!progress ? (
        error ? null : <Skeleton className="h-64 w-full" />
      ) : (
        <>
          {progress.rewards?.length ? <RewardSummary rewards={progress.rewards} fresh={fresh} /> : null}
          <ol aria-label={t("setupTitle")} className="divide-y divide-border rounded-xl border border-border bg-card">
            <Step
              number={1}
              done={appDone}
              title={teamApps.length > 0 ? t("setupStepTeamApp", { app: listApps(teamApps) }) : ownApp ? t("setupStepApp", { app: APP_NAME[ownApp] }) : t("setupStepAnyApp")}
              gain={<StepGain reward={reward(appStage)} fresh={fresh.includes(appStage)} text={t("setupGainApp")} />}
              action={organizationId ? <AppAction onAction={(app) => stepClicked("app", app)} onTeams={showTeams ? null : () => setTeamsOpen(true)} orgId={organizationId} teamApps={teamApps} ownApp={ownApp} /> : null}
            >
              {organizationId && (ownApp === "telegram" || ownApp === "imessage")
                ? <PersonalAppLink onAction={() => stepClicked("app")} orgId={organizationId} app={ownApp} linked={appDone} onChange={() => void refresh()} />
                : organizationId && showTeams ? <TeamsSetup onAction={() => stepClicked("app", "teams")} orgId={organizationId} progress={progress} /> : null}
            </Step>
            <Step
              number={2}
              done={toolsDone}
              title={t("setupStepTools")}
              gain={<StepGain text={t("setupGainTools")} />}
              action={<StepLink onClick={() => stepClicked("tools")} href="/connector" label={t("setupBrowseTools")} primary={appDone} />}
            />
            <Step
              number={3}
              done={teammatesDone}
              title={t("setupStepTeam")}
              gain={<StepGain reward={reward("team")} fresh={fresh.includes("team")} text={t("setupGainTeam")} />}
              action={role !== "admin" || !organizationId ? null : locked ? (
                <InvitePeopleButton organizationId={organizationId} emailInvites={emailInvites} onOpen={() => stepClicked("team")} variant="outline" size="sm">
                  {t("setupInvite")}
                </InvitePeopleButton>
              ) : (
                <StepLink onClick={() => stepClicked("team")} href="/members" label={t("setupInvite")} primary={ready} />
              )}
            />
            {required ? <Milestone opened={!locked} /> : null}
            {moreApps.length > 0 && !locked ? (
              <Step
                done={progress.linked.some((item) => !isTeamApp(item))}
                title={t("setupStepMore", { apps: listApps(moreApps) })}
                gain={reward("chat_app") ? <StepGain reward={reward("chat_app")} fresh={fresh.includes("chat_app")} text="" /> : null}
                action={<StepLink onClick={() => stepClicked("more_apps")} href="/channels" label={t("setupOpenChatApps")} />}
              />
            ) : null}
          </ol>
          {!locked && (!progress.tried || trying) ? (
            <TryOneThing
              onRun={() => { setTrying(true); stepClicked("first_task"); }}
              preferred={ownApp}
              onScheduled={() => void refresh()}
            />
          ) : null}
        </>
      )}
      <div className="flex justify-end">
        <Button type="button" disabled={locked} variant={ready ? "default" : "outline"} onClick={finish}>{t("setupFinish")}</Button>
      </div>
    </div>
  );
}

/** One step: what to do and what it brings. Without a number it is an extra, after the steps that count. */
function Step({ number, done, title, gain, action, children }: {
  number?: number;
  done: boolean;
  title: string;
  gain: React.ReactNode;
  action: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { t } = useLocale();
  return (
    <li className="space-y-3 p-4 sm:px-5">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums",
            done ? "border-success-dot bg-success-dot text-background" : "border-border text-muted-foreground",
          )}
        >
          {done ? <Check className="size-3.5" /> : number ?? <Plus className="size-3.5" />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
          <h2 className="text-[15px] font-medium">{title}</h2>
          {gain}
        </div>
        {done ? <span className="text-[13px] text-muted-foreground">{t("setupDone")}</span> : action}
      </div>
      {children ? <div className="pl-10">{children}</div> : null}
    </li>
  );
}

/** What the first two steps open, independent of invitations. */
function Milestone({ opened }: { opened: boolean }) {
  const { t } = useLocale();
  const Icon = opened ? LockOpen : Lock;
  return (
    <li className={cn("flex items-center gap-3 px-4 py-3 text-[13px] font-medium sm:px-5", opened ? "bg-success/10 text-success" : "bg-muted text-muted-foreground")}>
      <span aria-hidden className={cn("relative flex size-7 shrink-0 items-center justify-center", opened && "reward-pop")}>
        <Icon className="size-4" />
        {opened ? <RewardBurst /> : null}
      </span>
      {t(opened ? "setupOpened" : "setupOpens")}
    </li>
  );
}

function StepLink({ href, label, onClick, primary = false }: { href: string; label: string; onClick(): void; primary?: boolean }) {
  return <Link href={href} onClick={onClick} className={buttonVariants({ variant: primary ? "default" : "outline", size: "sm" })}>{label}</Link>;
}

/**
 * Step 1's button: Slack's own approval page, with a button beside it that opens Microsoft Teams' setup in the step
 * (`onTeams`, null once it is open); the app's dialog on Chat apps; or Chat apps itself.
 */
function AppAction({ orgId, teamApps, ownApp, onAction, onTeams }: {
  orgId: string; teamApps: SetupChatApp[]; ownApp: SetupChatApp | null; onAction(app?: SetupChatApp): void; onTeams: (() => void) | null;
}) {
  const { t } = useLocale();
  const slack = teamApps.includes("slack");
  // Undefined until read, so the button does not change under the pointer.
  const [slackInstall, setSlackInstall] = React.useState<string | null>();

  React.useEffect(() => {
    if (!slack) return;
    let cancelled = false;
    void readSlackConnection(orgId).then((result) => {
      if (!cancelled) setSlackInstall(result.status === 200 ? parseSlackConnection(result.body)?.installUrl ?? null : null);
    });
    return () => { cancelled = true; };
  }, [slack, orgId]);

  if (ownApp === "telegram" || ownApp === "imessage") return null;
  if (ownApp === "whatsapp") return <StepLink onClick={() => onAction()} href="/channels?connect=whatsapp" label={t("whatsappConnect")} primary />;
  if (!slack && teamApps.includes("teams")) return null;
  if (slack && slackInstall === undefined) return <Skeleton className="h-8 w-28" />;
  // A full-page navigation: the install route redirects to Slack's approval page, which returns to setup.
  if (slack && slackInstall) {
    return (
      <div className="flex flex-col gap-2 sm:flex-row">
        <a onClick={() => { rememberSlackStart(orgId, "setup"); onAction("slack"); }} href={slackSetupInstallUrl(slackInstall)} className={cn(buttonVariants({ size: "sm" }), "gap-2")}>
          <ChannelLogo id="slack" className="size-4" />
          {t("slackAddToSlack")}
        </a>
        {teamApps.includes("teams") && onTeams ? (
          <Button type="button" variant="outline" size="sm" onClick={onTeams} className="gap-2">
            <ChannelLogo id="teams" className="size-4" />
            {APP_NAME.teams}
          </Button>
        ) : null}
      </div>
    );
  }
  return <StepLink onClick={() => onAction()} href="/channels" label={t("setupOpenChatApps")} primary />;
}

/** Telegram and iMessage link without leaving the page: their own card, which this step reads again until it is linked. */
function PersonalAppLink({ orgId, app, linked, onChange, onAction }: { orgId: string; app: "telegram" | "imessage"; linked: boolean; onChange(): void; onAction(): void }) {
  React.useEffect(() => {
    if (linked) return;
    const timer = window.setInterval(onChange, 5_000);
    return () => window.clearInterval(timer);
  }, [linked, onChange]);
  return app === "telegram" ? <TelegramLinkRow onStart={onAction} orgId={orgId} /> : <ImessageLinkRow onStart={onAction} orgId={orgId} />;
}

/**
 * "Let Waka do it": a one-off task that runs right away, so the result arrives where the member will use Waka (their
 * linked chat app, else web chat) like any scheduled result.
 */
function TryOneThing({ preferred, onScheduled, onRun }: { onRun(): void; preferred: SetupChatApp | null; onScheduled(): void }) {
  const { t } = useLocale();
  const { state, addReminder } = useDemo();
  const targets = state.reminderTargets;
  const [defaultInstruction] = React.useState(() => t("setupTryDefault"));
  const [instruction, setInstruction] = React.useState(defaultInstruction);
  const [picked, setPicked] = React.useState<ReminderTarget | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: true; target: ReminderTarget } | { ok: false; error: string } | null>(null);
  const fallback = targets.find((target) => target === preferred) ?? targets.find((target) => target !== "web") ?? "web";
  const target = picked && targets.includes(picked) ? picked : fallback;
  const targetName = (value: ReminderTarget) => value === "web" ? t("remindersChannelWeb") : APP_NAME[value];

  async function run() {
    const text = instruction.trim();
    if (!text || busy) return;
    onRun();
    setBusy(true);
    setResult(null);
    const title = Array.from(text).slice(0, 60).join("");
    const written = await addReminder({
      entryPoint: "setup",
      title, instruction: text, chatId: null, visibility: "personal", contextMode: "task",
      schedule: { kind: "once", at: soonOnceAt() }, platform: target,
      setupTemplate: text === defaultInstruction.trim() ? "default" : "edited",
    });
    setBusy(false);
    setResult(written.error ? { ok: false, error: written.error } : { ok: true, target });
    if (!written.error) onScheduled();
  }

  return (
    <section aria-label={t("setupTryTitle")} className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5">
      <h2 className="text-[15px] font-medium">{t("setupTryTitle")}</h2>
      <Textarea aria-label={t("setupTryTitle")} value={instruction} onChange={(event) => setInstruction(event.target.value)} rows={2} maxLength={2000} />
      <div className="flex flex-wrap items-center gap-2">
        {targets.length > 1 ? (
          <Select value={target} onValueChange={(value) => setPicked(targets.find((item) => item === value) ?? null)}>
            <SelectTrigger className="h-8 w-auto min-w-40" aria-label={t("remindersFieldTarget")}>
              <SelectValue>
                {(value) => (
                  <span className="flex items-center gap-2">
                    <TaskChannelLogo channel={value as ReminderTarget} className="size-4" />
                    {targetName(value as ReminderTarget)}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {targets.map((value) => (
                <SelectItem key={value} value={value}>
                  <span className="flex items-center gap-2">
                    <TaskChannelLogo channel={value} className="size-4" />
                    {targetName(value)}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <Button type="button" size="sm" disabled={busy || !instruction.trim()} onClick={() => void run()}>{t("setupTryRun")}</Button>
      </div>
      <p aria-live="polite" className={cn("min-h-4 text-[13px]", result?.ok === false ? "text-destructive" : "text-muted-foreground")}>
        {result?.ok ? t("setupTryScheduled", { target: targetName(result.target) }) : result ? t(errorCopyKey(result.error)) : null}
      </p>
    </section>
  );
}
