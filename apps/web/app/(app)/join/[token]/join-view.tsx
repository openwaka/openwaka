"use client";

import { reportReturnSurface } from "@/lib/analytics/access-flow";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";

import { AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { ContinueAfterSignInButton } from "@/components/continue-after-sign-in";
import { EmailSignIn } from "@/components/email-sign-in";
import { OrgAvatar } from "@/components/org-avatar";
import { SocialSignIn, anySocialProvider, useSocialCallbackError } from "@/components/social-sign-in";
import { Button } from "@/components/ui/button";
import { rememberAutoJoin, takeAutoJoin } from "@/lib/auth/auto-join";
import { authClient } from "@/lib/auth/client";
import { useSignInSession } from "@/hooks/use-sign-in-session";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import type { LegalLinks } from "@/lib/auth/legal-links";
import type { SocialProviders } from "@/lib/auth/social-providers";
import { markFirstVisit } from "@/lib/first-visit";
import { canFocusField } from "@/hooks/use-mobile";
import { useLocale, type TranslationKey } from "@/lib/i18n";

/** Anonymous previews omit the team ID. POST returns organizationId after joining. */
type Team = { id?: string; name: string; logo: string | null };
type Phase =
  | { kind: "loading" }
  /** viewer is the user ID at preview time, or null when signed out. Use member only if viewer matches the current session. */
  | { kind: "ready"; team: Team; member: boolean; viewer: string | null }
  | { kind: "message"; key: TranslationKey };

/**
 * The team invite token grants access to the GET /api/join/{token} preview before sign-in.
 * Visitors who sign in or register here automatically join as members and enter the team's overview. Signed-in
 * visitors click Join team. Existing members go straight to the overview.
 * A reset or disabled token shows an expired-link message.
 */
export function JoinView({
  providers,
  legal,
  passwordSignIn,
}: {
  providers: SocialProviders;
  legal: LegalLinks;
  passwordSignIn: boolean;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const params = useParams<{ token: string }>();
  const token = typeof params.token === "string" ? params.token : "";
  const path = `/join/${token}`;
  const { data: session, isPending, isInitialPending, refetch } = useSignInSession();
  const userId = session?.user.id ?? null;
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [socialError, setSocialError] = useSocialCallbackError();
  useEffect(() => {
    if (session && !isInitialPending && phase.kind === "ready") reportReturnSurface("/join");
  }, [session, isInitialPending, phase.kind]);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (isInitialPending || phase.kind === "loading" || opened.current === token) return;
    opened.current = token;
    const state = phase.kind === "ready" ? "ready" : phase.key === "joinNotFound" ? "invalid" : "unavailable";
    trackProductEvent("waka_join_link_opened", { method: "link", link_state: state, signed_in: Boolean(session) });
  }, [token, isInitialPending, phase, session]);
  // Join automatically when code sign-in or an external provider callback establishes a session here.
  const autoJoin = useRef(false);

  useEffect(() => {
    if (token && takeAutoJoin(`/join/${token}`)) autoJoin.current = true;
  }, [token]);

  // Reload the preview when sign-in state changes to get the current user's membership.
  useEffect(() => {
    if (isPending || !token) return;
    let cancelled = false;
    void fetch(`/api/join/${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (response) => {
        if (cancelled) return;
        if (!response.ok) {
          setPhase({ kind: "message", key: response.status === 404 ? "joinNotFound" : "joinError" });
          return;
        }
        const body = (await response.json()) as { organization: Team; member?: boolean };
        if (!cancelled) setPhase({ kind: "ready", team: body.organization, member: body.member === true, viewer: userId });
      })
      .catch(() => {
        if (!cancelled) setPhase({ kind: "message", key: "joinError" });
      });
    return () => {
      cancelled = true;
    };
  }, [token, isPending, userId]);

  // The join button and automatic join can race. Allow only one request at a time.
  const acting = useRef(false);

  async function enter(organizationId: string) {
    acting.current = true;
    await authClient.organization.setActive({ organizationId });
    router.replace(CONSOLE_HOME);
    router.refresh();
  }

  async function join(team: Team) {
    if (acting.current) return;
    acting.current = true;
    const response = await fetch(`/api/join/${encodeURIComponent(token)}`, { method: "POST" }).catch(() => null);
    const body = response?.ok ? ((await response.json().catch(() => null)) as { organizationId?: string; joined?: boolean } | null) : null;
    if (!response?.ok || !body?.organizationId) {
      acting.current = false;
      setBusy(false);
      setPhase({ kind: "message", key: response?.status === 404 ? "joinNotFound" : "joinError" });
      return;
    }
    if (body.joined) markFirstVisit({ kind: "joined", team: team.name });
    await enter(body.organizationId);
  }

  const continueSignedIn = useEffectEvent((team: Team, member: boolean) => {
    if (acting.current) return;
    if (member && team.id) void enter(team.id);
    else if (autoJoin.current) {
      autoJoin.current = false;
      void join(team);
    }
  });
  useEffect(() => {
    if (phase.kind !== "ready" || !userId || phase.viewer !== userId) return;
    continueSignedIn(phase.team, phase.member);
  }, [phase, userId]);

  if (phase.kind === "ready" && !isInitialPending) {
    const { team } = phase;
    const heading = (
      <span className="flex items-center gap-3">
        <OrgAvatar name={team.name} logo={team.logo} className="size-10 rounded-lg" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{t("inviteJoinTitle", { org: team.name })}</span>
      </span>
    );

    if (!session) {
      const onSignedIn = async () => {
        autoJoin.current = true;
        await refetch();
      };
      return (
        <AuthShell>
          <EmailSignIn passwordSignIn={passwordSignIn}
            title={heading}
            legal={legal}
            above={
              <SocialSignIn
                providers={providers}
                callbackURL={path}
                errorKey={socialError}
                onError={setSocialError}
                onRedirect={() => rememberAutoJoin(path)}
              />
            }
            autoFocusEmail={!anySocialProvider(providers) || canFocusField()}
            submitLabel={t("joinAccept")}
            onSignedIn={onSignedIn}
          />
        </AuthShell>
      );
    }

    return (
      <AuthShell account>
        <div className="flex flex-col gap-7">
          <AuthTitle>{heading}</AuthTitle>
          <Button
            className={authButtonClass}
            disabled={busy || phase.member || phase.viewer !== userId}
            aria-busy={busy}
            onClick={() => {
              setBusy(true);
              void join(team);
            }}
          >
            {t("joinAccept")}
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell account={Boolean(session)}>
      <div className="flex flex-col gap-7">
        <AuthTitle>{t("inviteTitle")}</AuthTitle>
        <p className="text-sm text-muted-foreground">{t(phase.kind === "message" ? phase.key : "inviteLoading")}</p>
        {/* If the link expires (e.g. an admin resets it during registration), continue to the normal post-sign-in destination, creating a team if needed. */}
        {phase.kind === "message" && !isPending ? <ContinueAfterSignInButton /> : null}
      </div>
    </AuthShell>
  );
}
