"use client";

import { reportSocialCallbackError, signInStarted, signInFailed } from "@/lib/analytics/access-flow";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";

import { authButtonClass } from "@/components/auth-shell";
import { ChannelLogo } from "@/components/brand-icons";
import { GoogleMark } from "@/components/google-mark";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/client";
import { callbackProvider, mapGoogleCallbackError } from "@/lib/auth/google-callback-error";
import type { SocialProviders } from "@/lib/auth/social-providers";
import { useLocale, type TranslationKey } from "@/lib/i18n";

function readCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

function appendVia(url: string, via: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}via=${encodeURIComponent(via)}`;
}

/** Vercel WAF returns a plain-text 429 without an error code when it rate-limits an auth endpoint. See scripts/vercel-waf.mjs. */
function isRateLimited(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { status?: unknown }).status === 429);
}

/** Whether any external sign-in provider is enabled. Focus the email field automatically when none are enabled. */
export function anySocialProvider(providers: SocialProviders): boolean {
  return providers.aisa || providers.google || providers.slack || providers.microsoft;
}

/**
 * Map the provider's ?error= callback to a message (AIsa, Slack and Microsoft also set via=).
 * Compare during render so changing ?error= on this page updates the message without an effect that sets state.
 */
export function useSocialCallbackError(): [TranslationKey | null, (key: TranslationKey | null) => void] {
  const searchParams = useSearchParams();
  const callbackError = searchParams.get("error");
  const callbackVia = callbackProvider(searchParams.get("via"));
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(() => mapGoogleCallbackError(callbackError, callbackVia));
  const callbackKey = `${callbackError ?? ""}|${callbackVia ?? ""}`;
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (callbackError && reported.current !== callbackKey) {
      reported.current = callbackKey;
      reportSocialCallbackError(callbackVia, callbackError);
    }
  }, [callbackKey, callbackVia, callbackError]);
  const [seenCallbackKey, setSeenCallbackKey] = useState(callbackKey);
  if (seenCallbackKey !== callbackKey) {
    setSeenCallbackKey(callbackKey);
    const mapped = mapGoogleCallbackError(callbackError, callbackVia);
    if (mapped) setErrorKey(mapped);
  }
  return [errorKey, setErrorKey];
}

/**
 * Show AIsa, Google, Slack and Microsoft Teams buttons, errors and an Or divider above the email code form.
 * Both outcomes return to the local callbackURL. Call onRedirect before leaving for the provider so invite pages
 * can remember to join on return.
 * When no provider is enabled, show only errors.
 */
export function SocialSignIn({
  providers,
  callbackURL,
  errorKey,
  onError,
  onRedirect,
}: {
  providers: SocialProviders;
  callbackURL: string;
  errorKey: TranslationKey | null;
  onError: (key: TranslationKey | null) => void;
  onRedirect?: () => void;
}) {
  const { t } = useLocale();
  const error = errorKey ? (
    <p role="alert" className="text-sm text-destructive">
      {t(errorKey)}
    </p>
  ) : null;
  if (!anySocialProvider(providers)) return error;

  async function onGoogle() {
    onError(null);
    onRedirect?.();
    signInStarted("google");
    const result = await authClient.signIn.social({ provider: "google", callbackURL, errorCallbackURL: callbackURL });
    if (result.error) {
      signInFailed("google", "submit", result.error);
      onError(isRateLimited(result.error) ? "authErrorRateLimited" : (mapGoogleCallbackError(readCode(result.error)) ?? "loginErrorGoogle"));
    }
  }

  async function onAisa() {
    onError(null);
    onRedirect?.();
    const errorCallbackURL = appendVia(callbackURL, "aisa");
    signInStarted("aisa");
    const result = await authClient.signIn.social({ provider: "aisa", callbackURL, errorCallbackURL });
    if (result.error) {
      signInFailed("aisa", "submit", result.error);
      onError(
        isRateLimited(result.error) ? "authErrorRateLimited" : (mapGoogleCallbackError(readCode(result.error), "aisa") ?? "loginErrorAisa"),
      );
    }
  }

  async function onSlack() {
    onError(null);
    onRedirect?.();
    signInStarted("slack");
    const result = await authClient.signIn.social({ provider: "slack", callbackURL, errorCallbackURL: appendVia(callbackURL, "slack") });
    if (result.error) {
      signInFailed("slack", "submit", result.error);
      onError(
        isRateLimited(result.error) ? "authErrorRateLimited" : (mapGoogleCallbackError(readCode(result.error), "slack") ?? "loginErrorSlack"),
      );
    }
  }

  async function onTeams() {
    onError(null);
    onRedirect?.();
    signInStarted("microsoft");
    const result = await authClient.signIn.social({ provider: "microsoft", callbackURL, errorCallbackURL: appendVia(callbackURL, "microsoft") });
    if (result.error) {
      signInFailed("microsoft", "submit", result.error);
      onError(
        isRateLimited(result.error) ? "authErrorRateLimited" : (mapGoogleCallbackError(readCode(result.error), "microsoft") ?? "loginErrorTeams"),
      );
    }
  }

  return (
    <>
      <div className="flex flex-col gap-2.5">
        {providers.aisa ? (
          <Button type="button" variant="outline" className={authButtonClass} onClick={() => void onAisa()}>
            <Image src="/brands/aisa-mark.svg" alt="" aria-hidden width={20} height={20} className="size-5" />
            {t("loginAisa")}
          </Button>
        ) : null}
        {providers.google ? (
          <Button type="button" variant="outline" className={authButtonClass} onClick={() => void onGoogle()}>
            <GoogleMark className="size-5" />
            {t("loginGoogle")}
          </Button>
        ) : null}
        {providers.slack ? (
          <Button type="button" variant="outline" className={authButtonClass} onClick={() => void onSlack()}>
            <ChannelLogo id="slack" className="size-5" />
            {t("loginSlack")}
          </Button>
        ) : null}
        {providers.microsoft ? (
          <Button type="button" variant="outline" className={authButtonClass} onClick={() => void onTeams()}>
            <ChannelLogo id="teams" className="size-5" />
            {t("loginTeams")}
          </Button>
        ) : null}
      </div>
      {error}
      <div aria-hidden className="flex items-center gap-3 text-xs text-subtle-foreground">
        <span className="h-px flex-1 bg-border" />
        <span>{t("loginOr")}</span>
        <span className="h-px flex-1 bg-border" />
      </div>
    </>
  );
}
