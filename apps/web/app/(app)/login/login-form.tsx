"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { AuthShell, authButtonClass } from "@/components/auth-shell";
import { EmailSignIn } from "@/components/email-sign-in";
import { SocialSignIn, anySocialProvider, useSocialCallbackError } from "@/components/social-sign-in";
import { Button, buttonVariants } from "@/components/ui/button";
import { useSignInSession } from "@/hooks/use-sign-in-session";
import { continueAfterSignIn } from "@/lib/auth/after-sign-in";
import { chosenMethod, leadsToNativeSignIn, NATIVE_START_LINK } from "@/lib/auth/native-sign-in";
import { CONSOLE_HOME, sanitizeNextPath } from "@/lib/auth/post-auth-destination";
import type { LegalLinks } from "@/lib/auth/legal-links";
import type { SocialProviders } from "@/lib/auth/social-providers";
import { canFocusField } from "@/hooks/use-mobile";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { useSlackNotice, useSlackReturn } from "@/lib/analytics/slack-interactions";
import { slackLoginNotice, slackResultNotice } from "@/lib/slack-connection-view";

function socialCallbackURL(nextParam: string | null, connect: string | null): string {
  const query = new URLSearchParams();
  const safeNext = sanitizeNextPath(nextParam);
  if (safeNext) query.set("next", safeNext);
  if (connect) query.set("connect", connect);
  return query.size ? `/login?${query}` : "/login";
}

export function LoginForm({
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
  const searchParams = useSearchParams();
  const nextParam = searchParams.get("next");
  // The profile page sends people here to sign in again before they connect a Microsoft account.
  // Without a connected one, signing in with Microsoft would reach another Waka account, so it is not offered.
  const connectParam = searchParams.get("connect");
  const connect = connectParam === "microsoft" || connectParam === "another" ? connectParam : null;
  const offered = connect === "microsoft" ? { ...providers, microsoft: false } : providers;
  // Whoever chose email in the Waka app sees only the email form. SocialSignIn starts a provider chosen there.
  const emailOnly = chosenMethod(searchParams) === "email";
  const accountDeleted = searchParams.get("deleted") === "1";
  const slackResult = searchParams.get("slack");
  const slackNotice = slackLoginNotice(slackResult);
  const { data: session, isPending, isInitialPending, refetch } = useSignInSession();
  const userId = session?.user.id;
  useSlackReturn("login", null, slackResult !== null);
  useSlackNotice("login", !isInitialPending && !userId && slackNotice ? slackResultNotice(slackResult)?.result : undefined);
  const [socialErrorKey, setSocialErrorKey] = useSocialCallbackError();
  const [postAuthErrorKey, setPostAuthErrorKey] = useState<TranslationKey | null>(null);
  const [downloadPath, setDownloadPath] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Resolve the post-sign-in destination once at a time so StrictMode effects and session refreshes cannot create duplicate teams.
  // Retry only on request. Reload the teams first to pick up any team the previous attempt created.
  const routing = useRef(false);

  useEffect(() => {
    if (isPending || !userId || routing.current) return;
    routing.current = true;
    const fail = (key: TranslationKey) => {
      routing.current = false;
      setPostAuthErrorKey(key);
    };
    void continueAfterSignIn({ next: nextParam }).then((result) => {
      if (!result.ok) return fail(result.errorKey);
      // An attachment keeps this page open. Start a browser download without an App Router fetch.
      if (/^\/api\/teams\/files\/v1(?::|%3[Aa])[A-Za-z0-9_-]+$/.test(result.path)) {
        setDownloadPath(result.path);
        window.location.assign(result.path);
        return;
      }
      // A route that redirects to another site, such as the Slack install the native client opens, needs a real navigation.
      if (result.path.startsWith("/api/")) return window.location.assign(result.path);
      router.replace(result.path);
      router.refresh();
    });
  }, [attempt, isPending, nextParam, router, userId]);

  if (isInitialPending && !userId) {
    return (
      <AuthShell>
        <p className="text-sm text-muted-foreground">{t("accountLoading")}</p>
      </AuthShell>
    );
  }

  if (userId && downloadPath) {
    return (
      <AuthShell>
        <div className="flex flex-col items-start gap-4">
          <p role="status" className="text-sm text-muted-foreground">{t("loginDownloadStatus")}</p>
          <a href={downloadPath} className={buttonVariants({ className: authButtonClass })}>
            {t("loginDownloadRetry")}
          </a>
          <Link href={CONSOLE_HOME} className="text-sm underline underline-offset-2">
            {t("loginOpenWorkbench")}
          </Link>
        </div>
      </AuthShell>
    );
  }

  if (userId) {
    return (
      <AuthShell account={Boolean(postAuthErrorKey)}>
        {postAuthErrorKey ? (
          <div className="flex flex-col gap-4">
            <p role="alert" className="text-sm text-destructive">
              {t(postAuthErrorKey)}
            </p>
            <Button
              type="button"
              className={authButtonClass}
              onClick={() => {
                setPostAuthErrorKey(null);
                setAttempt((value) => value + 1);
              }}
            >
              {t("loginRetry")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("loginContinuing")}</p>
        )}
      </AuthShell>
    );
  }

  const onSignedIn = async () => {
    // Once a session exists, the effect above handles next, team creation, the team picker or the overview.
    setSocialErrorKey(null);
    setPostAuthErrorKey(null);
    await refetch();
  };

  return (
    <AuthShell>
      {accountDeleted ? (
        <p role="status" data-testid="account-deleted-notice" className="mb-4 rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm text-foreground">
          {t("loginAccountDeleted")}
        </p>
      ) : null}
      {connect ? (
        <p role="status" className="mb-4 rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm text-foreground">
          {t("loginBeforeConnecting")}
        </p>
      ) : null}
      {slackNotice ? (
        <p role="alert" className="mb-4 rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm text-foreground">
          {t(slackNotice)}
        </p>
      ) : null}
      <EmailSignIn
        passwordSignIn={passwordSignIn}
        title={t("loginTitle")}
        legal={legal}
        autoFocusEmail={emailOnly || !anySocialProvider(offered) || canFocusField()}
        above={emailOnly ? null : (
          <SocialSignIn
            providers={offered}
            callbackURL={socialCallbackURL(nextParam, connect)}
            errorKey={socialErrorKey}
            onError={setSocialErrorKey}
          />
        )}
        onSignedIn={onSignedIn}
      />
      {leadsToNativeSignIn(searchParams) ? (
        <a href={NATIVE_START_LINK} className={buttonVariants({ variant: "ghost", className: `mt-4 ${authButtonClass}` })}>{t("nativeSignInBack")}</a>
      ) : null}
    </AuthShell>
  );
}
