"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { useSignInSession } from "@/hooks/use-sign-in-session";
import { authClient } from "@/lib/auth/client";
import { nativeLoginHref } from "@/lib/auth/native-sign-in";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { visibleEmail } from "@/lib/utils";

/**
 * The last step of signing in to the Waka app (lib/auth/native-app-plugin.ts). The person confirms the account here, so
 * another app cannot take a session from a browser that is already signed in without them seeing it.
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
    const { data, error } = await authClient.$fetch<{ code: string }>("/native-app/code", { method: "POST", body: { challenge } });
    setBusy(false);
    if (error) toast.error(t("nativeSignInError"), { description: t(errorCopyKey(error)) });
    else window.location.assign(`waka://signed-in?${new URLSearchParams({ code: data.code, state })}`);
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
  return (
    <AuthShell account>
      <div className="flex flex-col gap-6">
        <AuthTitle>{t("nativeSignInTitle")}</AuthTitle>
        <p className="text-sm text-muted-foreground">{t("nativeSignInBody", { account: visibleEmail(session.user.email) || session.user.name })}</p>
        <div className="flex flex-col gap-2">
          <Button className={authButtonClass} disabled={busy} onClick={() => void open()}>{t("nativeSignInOpen")}</Button>
          <Button variant="outline" className={authButtonClass} disabled={busy} onClick={() => void switchAccount()}>{t("nativeSignInSwitch")}</Button>
        </div>
      </div>
    </AuthShell>
  );
}
