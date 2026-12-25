"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { PersonAvatar } from "@/components/person-avatar";
import { Button } from "@/components/ui/button";
import { useSignInSession } from "@/hooks/use-sign-in-session";
import { authClient } from "@/lib/auth/client";
import { nativeLoginHref } from "@/lib/auth/native-sign-in";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { visibleEmail } from "@/lib/utils";

/**
 * The last step of signing in to the Waka app (lib/auth/native-app-plugin.ts). The person confirms the account here, so
 * another app cannot take a session from a browser that is already signed in without them seeing it. A page cannot tell
 * whether its link opened the app, so it then also shows the digits to type there.
 */
export function NativeSignInView() {
  const { t } = useLocale();
  const router = useRouter();
  const params = useSearchParams();
  const challenge = params.get("challenge") ?? "";
  const state = params.get("state") ?? "";
  const method = params.get("method");
  const { data: session, isInitialPending, refetch } = useSignInSession();
  const [busy, setBusy] = useState(false);
  /** What the app takes instead of the link, once the person has confirmed. */
  const [digits, setDigits] = useState<string | null>(null);
  const signedOut = !isInitialPending && !session;
  // The method chosen in the app is for people who arrive signed out. Whoever signs out here wants another account, and
  // the provider would bring back the same one.
  const signedInHere = useRef(false);

  useEffect(() => {
    if (session) signedInHere.current = true;
    if (signedOut) router.replace(nativeLoginHref({ challenge, state, method: signedInHere.current ? null : method }));
  }, [challenge, method, router, session, signedOut, state]);

  async function open() {
    if (busy) return;
    setBusy(true);
    const { data, error } = await authClient.$fetch<{ code: string; digits: string }>("/native-app/code", { method: "POST", body: { challenge } });
    setBusy(false);
    if (error) return void toast.error(t("nativeSignInError"), { description: t(errorCopyKey(error)) });
    setDigits(data.digits);
    window.location.assign(`waka://signed-in?${new URLSearchParams({ code: data.code, state })}`);
  }

  async function switchAccount() {
    if (busy) return;
    setBusy(true);
    const { error } = await authClient.signOut();
    if (error) toast.error(t("accountErrorSignOut"), { description: t(errorCopyKey(error)) });
    else await refetch();
    setBusy(false);
  }

  if (!session) return <AuthShell>{null}</AuthShell>;
  if (digits) {
    const [before, after] = t("nativeSignInDigits", { digits: "\n" }).split("\n");
    return (
      <AuthShell account>
        <div className="flex flex-col gap-6">
          <AuthTitle>{t("nativeSignInDone")}</AuthTitle>
          <p className="text-sm text-muted-foreground">{t("nativeSignInReturn")}</p>
          <Button className={authButtonClass} disabled={busy} onClick={() => void open()}>{t("nativeSignInOpen")}</Button>
          <p className="text-sm text-muted-foreground">
            {before}<strong className="font-semibold whitespace-nowrap text-foreground tabular-nums">{digits.slice(0, 3)} {digits.slice(3)}</strong>{after}
          </p>
        </div>
      </AuthShell>
    );
  }
  const { id, name, email } = session.user;
  return (
    <AuthShell account>
      <div className="flex flex-col gap-6">
        <AuthTitle>{t("nativeSignInTitle")}</AuthTitle>
        <p className="text-sm text-muted-foreground">{t("nativeSignInBody")}</p>
        <div className="flex items-center gap-3 rounded-xl border p-3.5">
          <PersonAvatar id={id} label={name || visibleEmail(email)} className="size-9 text-sm" />
          <div className="min-w-0 text-sm">
            <p className="truncate font-medium">{name || visibleEmail(email)}</p>
            {name && visibleEmail(email) ? <p className="truncate text-muted-foreground">{visibleEmail(email)}</p> : null}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <Button className={authButtonClass} disabled={busy} onClick={() => void open()}>{t("loginContinue")}</Button>
          <Button variant="outline" className={authButtonClass} disabled={busy} onClick={() => void switchAccount()}>{t("nativeSignInSwitch")}</Button>
        </div>
      </div>
    </AuthShell>
  );
}
