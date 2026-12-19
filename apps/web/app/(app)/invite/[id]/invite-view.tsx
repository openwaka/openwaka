"use client";

import { accessFailureReason } from "@/lib/analytics/access-reason";
import { reportReturnSurface } from "@/lib/analytics/access-flow";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";

import { AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { ContinueAfterSignInButton } from "@/components/continue-after-sign-in";
import { EmailSignIn } from "@/components/email-sign-in";
import { PersonAvatar } from "@/components/person-avatar";
import { SocialSignIn, useSocialCallbackError } from "@/components/social-sign-in";
import { Button } from "@/components/ui/button";
import { fetchInvitationPreview } from "@/lib/api/real-client";
import type { InvitationPreview } from "@/lib/api/invitation-preview";
import { rememberAutoJoin, takeAutoJoin } from "@/lib/auth/auto-join";
import { authClient } from "@/lib/auth/client";
import { useSignInSession } from "@/hooks/use-sign-in-session";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import type { LegalLinks } from "@/lib/auth/legal-links";
import type { SocialProviders } from "@/lib/auth/social-providers";
import { markFirstVisit } from "@/lib/first-visit";
import { useLocale, type TranslationKey } from "@/lib/i18n";

type Phase =
  | { kind: "loading" }
  | { kind: "ready"; invitation: InvitationPreview }
  | { kind: "message"; key: TranslationKey };

/** Vercel WAF returns a plain-text 429 without an error code when it rate-limits an auth endpoint. See scripts/vercel-waf.mjs. */
function rateLimited(error: { status?: number } | null): boolean {
  return error?.status === 429;
}

function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * The invitation ID in the link lets visitors preview the team, inviter and role via GET /api/invitations/{id}
 * before signing in.
 * Visitors who sign in here with an emailed code or an external provider automatically accept and enter the
 * overview.
 * Signed-in visitors can join or decline. Existing members go straight to the overview. Better Auth requires a
 * verified email matching the invitation. Prompt users to switch accounts on a mismatch.
 */
export function InviteView({ providers, legal, passwordSignIn }: { providers: SocialProviders; legal: LegalLinks; passwordSignIn: boolean }) {
  const { t } = useLocale();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = typeof params.id === "string" ? params.id : "";
  const path = `/invite/${id}`;
  const { data: session, isInitialPending, refetch } = useSignInSession();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [socialError, setSocialError] = useSocialCallbackError();
  useEffect(() => {
    if (session && !isInitialPending && phase.kind === "ready") reportReturnSurface("/invite");
  }, [session, isInitialPending, phase.kind]);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (isInitialPending || phase.kind === "loading" || opened.current === id) return;
    opened.current = id;
    const state = phase.kind === "ready" ? (session && !sameEmail(session.user.email, phase.invitation.email) ? "wrong_account" : "ready")
      : phase.key === "inviteNotFound" ? "invalid" : "unavailable";
    trackProductEvent("waka_join_link_opened", { method: "email", link_state: state, signed_in: Boolean(session) });
  }, [id, isInitialPending, phase, session]);
  // Automatically accept when a session appears after code sign-in or an external provider callback on this page.
  const autoAccept = useRef(false);

  useEffect(() => {
    if (id && takeAutoJoin(`/invite/${id}`)) autoAccept.current = true;
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    fetchInvitationPreview(id)
      .then((result) => {
        if (cancelled) return;
        if (result.status === 200 && result.body.id) {
          setPhase({ kind: "ready", invitation: result.body as InvitationPreview });
          return;
        }
        // Existing members reopening the email link go straight to the team's overview.
        const memberOf = (result.body as { memberOf?: unknown }).memberOf;
        if (result.status === 404 && typeof memberOf === "string") {
          setPhase({ kind: "loading" });
          void authClient.organization.setActive({ organizationId: memberOf }).then(() => {
            router.replace(CONSOLE_HOME);
            router.refresh();
          });
          return;
        }
        setPhase({ kind: "message", key: result.status === 404 ? "inviteNotFound" : "inviteError" });
      })
      .catch(() => {
        if (!cancelled) setPhase({ kind: "message", key: "inviteError" });
      });
    return () => {
      cancelled = true;
    };
  }, [id, router]);

  // The button and automatic acceptance can race. Allow only one request at a time.
  const accepting = useRef(false);
  function accept(invitation: InvitationPreview) {
    if (accepting.current) return;
    accepting.current = true;
    // Disable decline and the other actions while acceptance is in flight.
    setBusy(true);
    void authClient.organization.acceptInvitation({ invitationId: invitation.id }).then(async (accepted) => {
      if (accepted.error) {
        trackProductEvent("waka_join_failed", { method: "email", reason: accessFailureReason(accepted.error) });
        accepting.current = false;
        setBusy(false);
        setPhase({
          kind: "message",
          key: rateLimited(accepted.error)
            ? "authErrorRateLimited"
            : accepted.error.status === 403
              ? "inviteWrongAccount"
              : "inviteError",
        });
        return;
      }
      await authClient.organization.setActive({ organizationId: accepted.data?.member.organizationId ?? null });
        markFirstVisit({ kind: "joined", team: invitation.organizationName });
      router.replace(CONSOLE_HOME);
      router.refresh();
    });
  }

  const acceptAfterSignIn = useEffectEvent((invitation: InvitationPreview, email: string) => {
    if (!autoAccept.current) return;
    autoAccept.current = false;
    // If the signed-in email differs from the invited one, show the account switch prompt below.
    if (sameEmail(email, invitation.email)) accept(invitation);
  });
  const signedInEmail = session?.user.email ?? null;
  useEffect(() => {
    if (phase.kind === "ready" && signedInEmail) acceptAfterSignIn(phase.invitation, signedInEmail);
  }, [phase, signedInEmail]);

  async function onDecline(invitation: InvitationPreview) {
    if (busy || accepting.current) return;
    setBusy(true);
    const declined = await authClient.organization.rejectInvitation({ invitationId: invitation.id });
    setBusy(false);
    setPhase({
      kind: "message",
      key: !declined.error ? "inviteDeclined" : rateLimited(declined.error) ? "authErrorRateLimited" : "inviteError",
    });
  }

  async function onSwitchAccount() {
    if (busy) return;
    setBusy(true);
    await authClient.signOut();
    setBusy(false);
    await refetch();
  }

  if (phase.kind !== "ready" || isInitialPending) {
    return (
      <AuthShell account={Boolean(session)}>
        <div className="flex flex-col gap-7">
          <AuthTitle>{t("inviteTitle")}</AuthTitle>
          <p className="text-sm text-muted-foreground">
            {phase.kind === "message" ? t(phase.key) : t("inviteLoading")}
          </p>
          {phase.kind === "message" && phase.key === "inviteDeclined" ? (
            // Return to the landing page after a decline. Signed-in users can open the console from there.
            <Button className={authButtonClass} render={<Link href="/" />} nativeButton={false}>
              {t("inviteBackHome")}
            </Button>
          ) : phase.kind === "message" && !isInitialPending ? (
            // For a missing invitation or an error, use the normal post-sign-in destination, creating a team if necessary.
            <ContinueAfterSignInButton />
          ) : null}
        </div>
      </AuthShell>
    );
  }

  const { invitation } = phase;
  const inviter = (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <PersonAvatar id={invitation.inviterId} label={invitation.inviterName} className="size-[22px] text-[11px]" />
      <span className="min-w-0">
        {t("inviteBody", {
          inviter: invitation.inviterName,
          email: invitation.email,
          role: t(invitation.role === "admin" ? "orgsRoleAdmin" : "orgsRoleMember"),
        })}
      </span>
    </p>
  );
  // Allow long team names without spaces to wrap within the page.
  const title = <span className="[overflow-wrap:anywhere]">{t("inviteJoinTitle", { org: invitation.organizationName })}</span>;

  if (!session) {
    return (
      <AuthShell>
        <EmailSignIn passwordSignIn={passwordSignIn}
          title={title}
          legal={legal}
          above={
            <>
              {inviter}
              <SocialSignIn
                providers={providers}
                callbackURL={path}
                errorKey={socialError}
                onError={setSocialError}
                onRedirect={() => rememberAutoJoin(path)}
              />
            </>
          }
          initialEmail={invitation.email}
          lockEmail
          submitLabel={t("joinAccept")}
          onSignedIn={async () => {
            autoAccept.current = true;
            await refetch();
          }}
        />
      </AuthShell>
    );
  }

  if (!sameEmail(session.user.email, invitation.email)) {
    return (
      <AuthShell account>
        <div className="flex flex-col gap-7">
          <div className="flex flex-col gap-2.5">
            <AuthTitle>{title}</AuthTitle>
            {inviter}
          </div>
          <p className="text-sm">{t("inviteWrongAccount")}</p>
          <Button className={authButtonClass} disabled={busy} onClick={() => void onSwitchAccount()}>
            {t("inviteSwitchAccount")}
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell account>
      <div className="flex flex-col gap-7">
        <div className="flex flex-col gap-2.5">
          <AuthTitle>{title}</AuthTitle>
          {inviter}
        </div>
        <div className="flex flex-col gap-2.5">
          <Button className={authButtonClass} disabled={busy} aria-busy={busy} onClick={() => {
              setBusy(true);
              accept(invitation);
            }}>
            {t("joinAccept")}
          </Button>
          <Button variant="ghost" className="self-center text-muted-foreground" disabled={busy} onClick={() => void onDecline(invitation)}>
            {t("inviteDecline")}
          </Button>
        </div>
      </div>
    </AuthShell>
  );
}
