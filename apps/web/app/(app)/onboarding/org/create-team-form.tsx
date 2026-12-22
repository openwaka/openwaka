"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { accessFailureReason } from "@/lib/analytics/access-reason";
import { errorCopyKey } from "@/lib/error-copy";

import { AuthField, AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { ChannelLogo } from "@/components/brand-icons";
import { OrgAvatar } from "@/components/org-avatar";
import { Button } from "@/components/ui/button";
import { fetchMeContext } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { createOrganizationRetryingSlugCollision } from "@/lib/auth/org-slug";
import { CONSOLE_HOME, loginHref, SLACK_INSTALL_PATH } from "@/lib/auth/post-auth-destination";
import type { ChatAppId } from "@/lib/chat-apps";
import { markFirstVisit } from "@/lib/first-visit";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { browserTimeZone } from "@/lib/time-zone";

/** Where a new team talks to Waka: a chat app this deployment offers, or web chat alone for now. */
export type SetupApp = ChatAppId | "web";

const APP_HINT: Record<SetupApp, TranslationKey> = {
  slack: "onboardingAppSlack",
  telegram: "onboardingAppPrivate",
  whatsapp: "onboardingAppPrivate",
  imessage: "onboardingAppImessage",
  web: "onboardingAppWeb",
};
const APP_NAME: Record<ChatAppId, string> = { slack: "Slack", telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage" };

/**
 * Names the new team and asks where it will talk to Waka, among `apps` (Slack first). The choice only decides which
 * app the setup page opens with; nothing is stored for it.
 */
export function CreateTeamForm({ apps }: { apps: ChatAppId[] }) {
  const { t } = useLocale();
  const router = useRouter();
  const installSlack = useSearchParams().get("next") === SLACK_INSTALL_PATH;
  const { data: session, isPending } = authClient.useSession();
  const user = session?.user;
  const userId = user?.id;
  const [name, setName] = useState("");
  const choices: SetupApp[] = [...apps, "web"];
  const [app, setApp] = useState<SetupApp>(choices[0]);
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  // null while loading. A deployment that already hosts its one team asks for an invitation instead of a team name.
  const firstTeam = useRef(false);
  const [canCreateTeam, setCanCreateTeam] = useState<boolean | null>(null);

  useEffect(() => {
    if (isPending || userId) return;
    router.replace(installSlack ? loginHref(SLACK_INSTALL_PATH) : "/login");
  }, [installSlack, isPending, router, userId]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void fetchMeContext().then((me) => {
      if (cancelled) return;
      firstTeam.current = me.status === 200 && Array.isArray(me.body.organizations) && me.body.organizations.length === 0;
      // If the context cannot be read, show the form: the server still refuses a team it does not accept.
      if (me.status !== 200 || me.body.canCreateTeam !== false) setCanCreateTeam(true);
      else if ((me.body.organizations ?? []).length > 0) router.replace(installSlack ? loginHref(SLACK_INSTALL_PATH) : CONSOLE_HOME);
      else setCanCreateTeam(false);
    });
    return () => {
      cancelled = true;
    };
  }, [installSlack, router, userId]);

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
    if (firstTeam.current) trackProductEvent("waka_onboarding_team_submitted", { selected_channel: app });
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
    router.push(installSlack ? SLACK_INSTALL_PATH : `/setup?app=${app}`);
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
          <AuthTitle>{t("onboardingClosedTitle")}</AuthTitle>
          <p className="text-sm text-muted-foreground">{t("onboardingClosedBody")}</p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell account>
      <div className="flex flex-col gap-7">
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
          {!installSlack && apps.length > 0 ? (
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
                    <span className="flex items-center gap-2 text-sm font-medium">
                      {choice === "web" ? t("onboardingAppWebName") : APP_NAME[choice]}
                      {choice === "slack" ? (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{t("onboardingRecommended")}</span>
                      ) : null}
                    </span>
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
