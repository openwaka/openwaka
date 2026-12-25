"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { SettingRow } from "@/components/settings-panel";
import { Button } from "@/components/ui/button";
import { accessFailureReason } from "@/lib/analytics/access-reason";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { authClient } from "@/lib/auth/client";
import { microsoftCancelled } from "@/lib/auth/microsoft-cancelled";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";

const provider = "microsoft";
const RETURN_PARAM = "microsoft";
/** Holds the person who pressed "Sign in again" here, so the page goes on to Microsoft once they are back. */
const RESUME_KEY = "waka_connect_microsoft";

/** Better Auth's callback codes. Every other code means Microsoft did not name an accepted work account. */
function callbackErrorKey(code: string): TranslationKey {
  return code === "account_already_linked_to_different_user" ? "accountMicrosoftInUse" : "accountMicrosoftError";
}

function rememberResume(userId: string) {
  try {
    window.sessionStorage.setItem(RESUME_KEY, userId);
  } catch {
    // Storage may be blocked by the browser: the person presses Connect once more.
  }
}

/** Reads and clears it, so it works once and never for someone else who signs in here. */
function takeResume(): string | null {
  try {
    const userId = window.sessionStorage.getItem(RESUME_KEY);
    window.sessionStorage.removeItem(RESUME_KEY);
    return userId;
  } catch {
    return null;
  }
}

/** Lets a signed-in person connect the Microsoft work account they use in Teams, whose email may differ from theirs here. */
export function MicrosoftAccount() {
  const { t } = useLocale();
  const router = useRouter();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const [stale, setStale] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  const userId = authClient.useSession().data?.user.id;

  useEffect(() => {
    let current = true;
    void authClient.listAccounts().then(({ data, error }) => {
      if (!current) return;
      if (error) setErrorKey(errorCopyKey(error));
      else setConnected(data.some(account => account.providerId === provider));
    });
    return () => { current = false; };
  }, []);

  // Microsoft returns here. Taking the outcome out of the address keeps a reload from reporting it again.
  useEffect(() => {
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get(RETURN_PARAM);
    if (!outcome) return;
    const code = url.searchParams.get("error");
    const cancelled = microsoftCancelled(code, url.searchParams.get("error_description"));
    for (const name of [RETURN_PARAM, "error", "error_description"]) url.searchParams.delete(name);
    window.history.replaceState(null, "", url);
    // Cancelling at Microsoft changes nothing and needs no explanation.
    if (cancelled) return;
    if (outcome === "connected") {
      trackProductEvent("waka_account_link", { provider, stage: "completed" });
      toast.success(t("accountMicrosoftSaved"));
    } else {
      trackProductEvent("waka_account_link", { provider, stage: "failed", reason: accessFailureReason({ code }) });
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is read once, on return from Microsoft
      setErrorKey(callbackErrorKey(code ?? ""));
    }
  }, [t]);

  // Going back from Microsoft can restore this page as it was left.
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setPending(false); };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  const resume = useEffectEvent(() => void connect());
  useEffect(() => {
    if (userId && takeResume() === userId) resume();
  }, [userId]);

  async function connect() {
    if (pending) return;
    setPending(true);
    setErrorKey(null);
    trackProductEvent("waka_account_link", { provider, stage: "started" });
    const { error } = await authClient.linkSocial({
      provider, callbackURL: `/account?${RETURN_PARAM}=connected`, errorCallbackURL: `/account?${RETURN_PARAM}=failed`,
    });
    // Without an error the browser is on its way to Microsoft.
    if (!error) return;
    trackProductEvent("waka_account_link", { provider, stage: "failed", reason: accessFailureReason(error) });
    setPending(false);
    setStale(error.code === "FRESH_SESSION_REQUIRED");
    setErrorKey(error.code === "FRESH_SESSION_REQUIRED" ? "accountMicrosoftStale" : errorCopyKey(error));
  }

  async function signInAgain() {
    if (pending) return;
    setPending(true);
    const { error } = await authClient.signOut();
    if (error) {
      setPending(false);
      setErrorKey("accountErrorSignOut");
      return;
    }
    if (userId) rememberResume(userId);
    // Signing in with a Microsoft account that is not connected yet would open or create a different Waka account.
    router.replace(`/login?next=%2Faccount&connect=${connected ? "another" : "microsoft"}`);
    router.refresh();
  }

  return (
    <SettingRow label={t("accountMicrosoft")} hint={t("accountMicrosoftHint")}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-muted-foreground">
          {connected === null ? null : t(connected ? "accountMicrosoftConnected" : "accountMicrosoftNotConnected")}
        </span>
        <Button type="button" variant="outline" size="sm" disabled={pending || (connected === null && !errorKey)} onClick={() => void (stale ? signInAgain() : connect())}>
          {t(stale ? "accountMicrosoftSignInAgain" : connected ? "accountMicrosoftConnectAnother" : "accountMicrosoftConnect")}
        </Button>
      </div>
      {errorKey ? <p role="alert" className="mt-1.5 text-2sm text-destructive">{t(errorKey)}</p> : null}
    </SettingRow>
  );
}
