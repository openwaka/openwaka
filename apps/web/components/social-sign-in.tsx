"use client";

import { reportSocialCallbackError, signInStarted, signInFailed } from "@/lib/analytics/access-flow";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";

import { authButtonClass } from "@/components/auth-shell";
import { ChannelLogo } from "@/components/brand-icons";
import { GoogleMark } from "@/components/google-mark";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/client";
import { callbackProvider, mapGoogleCallbackError, SOCIAL_SIGN_IN_ERRORS, type SocialLoginProvider } from "@/lib/auth/google-callback-error";
import { takeChosenProvider } from "@/lib/auth/native-sign-in";
import type { SocialProviders } from "@/lib/auth/social-providers";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { cn } from "cn";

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
  return providers.aisa || providers.google || providers.slack || providers.microsoft || providers.apple;
}

/**
 * Map the provider's ?error= callback to a message (all but Google also set via=).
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
 * Show AIsa, Google, Slack, Apple and Microsoft Teams buttons, errors and an Or divider above the email code form.
 * Both outcomes return to the local callbackURL. Call onRedirect before leaving for the provider so invite pages
 * can remember to join on return.
 * When no provider is enabled, show only errors.
 * On the login page, the provider that the person already chose in the Waka app starts by itself.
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
  const [pending, setPending] = useState(false);
  // Going back from the provider can restore this page as it was left.
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setPending(false); };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);
  const startChosen = useEffectEvent((provider: SocialLoginProvider) => {
    if (providers[provider]) void start(provider);
    else onError(SOCIAL_SIGN_IN_ERRORS[provider]);
  });
  useEffect(() => {
    const provider = takeChosenProvider();
    if (provider) startChosen(provider);
  }, []);
  const error = errorKey ? (
    <p role="alert" className="text-sm text-destructive">
      {t(errorKey)}
    </p>
  ) : null;
  if (!anySocialProvider(providers)) return error;

  async function start(provider: SocialLoginProvider) {
    // The provider page can take seconds to open. A second tap would replace the pending sign-in state and hit the rate limit.
    if (pending) return;
    setPending(true);
    onError(null);
    onRedirect?.();
    signInStarted(provider);
    const errorCallbackURL = provider === "google" ? callbackURL : appendVia(callbackURL, provider);
    const result = await authClient.signIn.social({ provider, callbackURL, errorCallbackURL }).catch((error: unknown) => ({ error }));
    if (!result.error) return;
    setPending(false);
    signInFailed(provider, "submit", result.error);
    onError(
      isRateLimited(result.error)
        ? "authErrorRateLimited"
        : (mapGoogleCallbackError(readCode(result.error), provider) ?? SOCIAL_SIGN_IN_ERRORS[provider]),
    );
  }

  return (
    <>
      <div className="flex flex-col gap-2.5">
        {providers.aisa ? (
          <Button type="button" variant="outline" className={authButtonClass} disabled={pending} onClick={() => void start("aisa")}>
            <Image src="/brands/aisa-mark.svg" alt="" aria-hidden width={20} height={20} className="size-5" />
            {t("loginAisa")}
          </Button>
        ) : null}
        {providers.google ? (
          <Button type="button" variant="outline" className={authButtonClass} disabled={pending} onClick={() => void start("google")}>
            <GoogleMark className="size-5" />
            {t("loginGoogle")}
          </Button>
        ) : null}
        {providers.slack ? (
          <Button type="button" variant="outline" className={authButtonClass} disabled={pending} onClick={() => void start("slack")}>
            <ChannelLogo id="slack" className="size-5" />
            {t("loginSlack")}
          </Button>
        ) : null}
        {providers.apple ? (
          // Apple's rules: black on white in every theme, the size of the others, and its logo file at the button's full height.
          <Button type="button" variant="outline" className={cn(authButtonClass, "bg-white text-black hover:bg-white")} disabled={pending} onClick={() => void start("apple")}>
            <Image src="/brands/apple-sign-in.png" alt="" aria-hidden width={42} height={42} className="-mx-3 size-[42px] max-w-none" />
            {t("loginApple")}
          </Button>
        ) : null}
        {providers.microsoft ? (
          <Button type="button" variant="outline" className={authButtonClass} disabled={pending} onClick={() => void start("microsoft")}>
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
