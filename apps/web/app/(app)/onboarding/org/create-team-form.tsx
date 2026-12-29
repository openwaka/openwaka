"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";
import { useSlackNotice } from "@/lib/analytics/slack-interactions";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Plug, Users } from "lucide-react";
import { toast } from "sonner";
import { accessFailureReason } from "@/lib/analytics/access-reason";
import { errorCopyKey } from "@/lib/error-copy";

import { AuthField, AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { ChannelLogo } from "@/components/brand-icons";
import { OrgAvatar } from "@/components/org-avatar";
import { StepGain, useCredits } from "@/components/starter-reward";
import { Button } from "@/components/ui/button";
import { fetchMeContext } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { createOrganizationRetryingSlugCollision } from "@/lib/auth/org-slug";
import { CONSOLE_HOME, loginHref, sanitizeNextPath, SLACK_INSTALL_PATH } from "@/lib/auth/post-auth-destination";
import type { ChatAppId } from "@/lib/chat-apps";
import { markFirstVisit } from "@/lib/first-visit";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { rememberSetupDestination, takeSetupDestination } from "@/lib/setup-destination";
import { slackLoginNotice, slackResultNotice } from "@/lib/slack-connection-view";
import type { StarterReward } from "@/lib/starter-rewards";
import { browserTimeZone } from "@/lib/time-zone";

/** Where a new team talks to Waka on a deployment without Slack: a chat app it offers, or web chat alone for now. */
type SetupApp = Exclude<ChatAppId, "slack"> | "web";

const APP_HINT: Record<SetupApp, TranslationKey> = {
  telegram: "onboardingAppPrivate",
  whatsapp: "onboardingAppPrivate",
  imessage: "onboardingAppImessage",
  web: "onboardingAppWeb",
};
const APP_NAME: Record<Exclude<SetupApp, "web">, string> = { telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage" };

/**
 * Names the new team. With `slack`, every team starts by adding Waka there, so the form shows setup's three steps and what
 * each brings, with `rewards` (the starter credits a new team can unlock) when it gets any. Without it, the form asks where
 * the team will talk to Waka among `apps`; the choice only decides which app the setup page opens with. `noCredits`: billing
 * is on and this account has already used its starter offer, so the form says that the team starts at zero.
 */
export function CreateTeamForm({ slack, apps, rewards, noCredits }: { slack: boolean; apps: ChatAppId[]; rewards: StarterReward[] | null; noCredits: boolean }) {
  const { t } = useLocale();
  const router = useRouter();
  // The page the person was opening. Slack installation and setup come right after the team, any other page once setup is done.
  const searchParams = useSearchParams();
  const next = sanitizeNextPath(searchParams.get("next"));
  // Slack was not added, because the person has a team in another account.
  const slackResult = searchParams.get("slack");
  const slackNotice = slackLoginNotice(slackResult);
  const installSlack = next === SLACK_INSTALL_PATH;
  const { data: session, isPending } = authClient.useSession();
  const user = session?.user;
  const userId = user?.id;
  const [name, setName] = useState("");
  const choices: SetupApp[] = [...apps.filter((id) => id !== "slack"), "web"];
  const [app, setApp] = useState<SetupApp>(choices[0]);
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  // null while loading. A deployment that already hosts its one team asks for an invitation instead of a team name.
  const firstTeam = useRef(false);
  const [canCreateTeam, setCanCreateTeam] = useState<boolean | null>(null);
  useSlackNotice("onboarding", userId && canCreateTeam !== null && slackNotice ? slackResultNotice(slackResult)?.result : undefined);

  useEffect(() => {
    if (isPending || userId) return;
    router.replace(next ? loginHref(next) : "/login");
  }, [next, isPending, router, userId]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void fetchMeContext().then((me) => {
      if (cancelled) return;
      firstTeam.current = me.status === 200 && Array.isArray(me.body.organizations) && me.body.organizations.length === 0;
      // If the context cannot be read, show the form: the server still refuses a team it does not accept.
      if (me.status !== 200 || me.body.canCreateTeam !== false) setCanCreateTeam(true);
      else if ((me.body.organizations ?? []).length > 0) router.replace(installSlack ? loginHref(next) : next ?? CONSOLE_HOME);
      else setCanCreateTeam(false);
    });
    return () => {
      cancelled = true;
    };
  }, [installSlack, next, router, userId]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorKey("onboardingNameRequired");
      return;
    }
    setErrorKey(null);
    setPending(true);
    // The team's time zone starts as the creator's browser zone; admins can change it in team settings.
    const timeZone = browserTimeZone();
    if (firstTeam.current) trackProductEvent("waka_onboarding_team_submitted", { selected_channel: slack ? "slack" : app });
    const result = await createOrganizationRetryingSlugCollision(
      (slug) => authClient.organization.create({ name: trimmed, slug, ...(timeZone ? { timeZone } : {}) }),
      trimmed,
    );
    const organizationId = result.data?.id;
    if (result.error || !organizationId) {
      trackProductEvent("waka_team_creation_failed", { entry_point: "onboarding", reason: accessFailureReason(result.error) });
      setPending(false);
      toast.error(t("accountErrorCreateOrg"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    const active = await authClient.organization.setActive({ organizationId });
    if (active.error) {
      setPending(false);
      toast.error(t("accountErrorSetActive"), { description: t(errorCopyKey(active.error)) });
      return;
    }
    markFirstVisit({ kind: "created" });
    const setup = slack ? "/setup" : `/setup?app=${app}`;
    const direct = installSlack || next?.startsWith("/setup?") ? next : null;
    if (next && !direct && next !== "/setup") rememberSetupDestination(next);
    // Forget a page kept for an earlier team, possibly by someone else in this tab.
    else takeSetupDestination();
    router.push(direct ?? setup);
    router.refresh();
  }

  if (isPending || !user || canCreateTeam === null) {
    return (
      <AuthShell account={Boolean(user)}>
        <p className="text-sm text-muted-foreground">{t("accountLoading")}</p>
      </AuthShell>
    );
  }

  if (!canCreateTeam) {
    return (
      <AuthShell account>
        <div className="flex flex-col gap-7">
          {slackNotice ? (
            <p role="alert" className="rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm text-foreground">
              {t(slackNotice)}
            </p>
          ) : null}
          <AuthTitle>{t("onboardingClosedTitle")}</AuthTitle>
          <p className="text-sm text-muted-foreground">{t("onboardingClosedBody")}</p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell account>
      <div className="flex flex-col gap-7">
        {slackNotice ? (
          <p role="alert" className="rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm text-foreground">
            {t(slackNotice)}
          </p>
        ) : null}
        <AuthTitle>{t("onboardingTitle")}</AuthTitle>
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void onSubmit(event)}>
          <AuthField label={t("onboardingOrgName")}>
            <span className="flex h-11 items-center gap-2.5 rounded-md border border-input bg-card px-3 transition-colors hover:border-input-hover focus-within:border-ring focus-within:ring-1 focus-within:ring-ring">
              {name.trim() ? (
                <OrgAvatar name={name} className="size-6 rounded-sm text-xs" />
              ) : (
                <span aria-hidden className="size-6 shrink-0 bg-muted" />
              )}
              <input
                className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none"
                value={name}
                onChange={(event) => setName(event.target.value)}
                name="organization-name"
                autoComplete="organization"
                maxLength={80}
                aria-invalid={errorKey === "onboardingNameRequired" || undefined}
                required
              />
            </span>
          </AuthField>
          {noCredits ? <p className="text-[13px] text-muted-foreground">{t("onboardingNoRewards")}</p> : null}
          {!installSlack && slack ? <StepsAhead rewards={rewards} /> : null}
          {!installSlack && !slack && apps.length > 0 ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-[13px] font-medium">{t("onboardingWhere")}</legend>
              {choices.map((choice) => (
                <label
                  key={choice}
                  className="flex cursor-pointer items-center gap-3 rounded-md border border-input bg-card px-3 py-2.5 transition-colors hover:border-input-hover has-[:checked]:border-foreground has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring"
                >
                  <input type="radio" name="app" value={choice} checked={app === choice} onChange={() => setApp(choice)} className="sr-only" />
                  <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background">
                    {choice === "web" ? <span className="text-xs font-semibold text-muted-foreground">Web</span> : <ChannelLogo id={choice} className="size-5" />}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium">{choice === "web" ? t("onboardingAppWebName") : APP_NAME[choice]}</span>
                    <span className="text-[13px] text-muted-foreground">{t(APP_HINT[choice])}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
          {errorKey ? (
            <p role="alert" className="text-sm text-destructive">
              {t(errorKey)}
            </p>
          ) : null}
          <Button type="submit" className={authButtonClass} disabled={pending} aria-busy={pending}>
            {pending ? t("onboardingSubmitting") : t("onboardingSubmit")}
          </Button>
        </form>
      </div>
    </AuthShell>
  );
}

/** Setup's three steps with what each brings, and the credits a new team starts with. */
function StepsAhead({ rewards }: { rewards: StarterReward[] | null }) {
  const { t } = useLocale();
  const format = useCredits();
  const reward = (stage: StarterReward["stage"]) => rewards?.find((item) => item.stage === stage);
  const now = reward("signup")?.credits ?? 0;
  const more = (reward("slack")?.credits ?? 0) + (reward("team")?.credits ?? 0);
  const steps = [
    { icon: <ChannelLogo id="slack" className="size-5" />, title: t("setupStepTeamApp", { app: "Slack" }), gain: <StepGain reward={reward("slack")} text={t("setupGainApp")} /> },
    { icon: <Plug className="size-4" />, title: t("setupStepTools"), gain: <StepGain text={t("setupGainTools")} /> },
    { icon: <Users className="size-4" />, title: t("setupStepTeam"), gain: <StepGain reward={reward("team")} text={t("setupGainTeam")} /> },
  ];
  return (
    <div className="space-y-2.5">
      {now > 0 && more > 0 ? <p className="text-[13px] font-medium">{t("onboardingRewards", { now: format(now), more: format(more) })}</p> : null}
      <ol aria-label={t("setupTitle")} className="divide-y divide-border rounded-xl border border-border bg-card">
        {steps.map(({ icon, title, gain }) => (
          <li key={title} className="flex items-center gap-3 px-3 py-2.5">
            <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">{icon}</span>
            <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-sm font-medium">{title}</span>
              {gain}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
