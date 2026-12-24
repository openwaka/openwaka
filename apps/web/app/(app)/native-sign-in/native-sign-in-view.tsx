"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { useSignInSession } from "@/hooks/use-sign-in-session";
import { authClient } from "@/lib/auth/client";
import { loginHref } from "@/lib/auth/post-auth-destination";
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
  const { data: session, isInitialPending } = useSignInSession();
  const [busy, setBusy] = useState(false);
  const signedOut = !isInitialPending && !session;

  useEffect(() => {
    if (signedOut) router.replace(loginHref(`/native-sign-in?${new URLSearchParams({ challenge, state })}`));
  }, [challenge, router, signedOut, state]);

  async function open() {
    if (busy) return;
    setBusy(true);
    const { data, error } = await authClient.$fetch<{ code: string }>("/native-app/code", { method: "POST", body: { challenge } });
    setBusy(false);
    if (error) toast.error(t("nativeSignInError"), { description: t(errorCopyKey(error)) });
    else window.location.assign(`waka://signed-in?${new URLSearchParams({ code: data.code, state })}`);
  }

  if (!session) return <AuthShell>{null}</AuthShell>;
  return (
    <AuthShell account>
      <div className="flex flex-col gap-6">
        <AuthTitle>{t("nativeSignInTitle")}</AuthTitle>
        <p className="text-sm text-muted-foreground">{t("nativeSignInBody", { account: visibleEmail(session.user.email) || session.user.name })}</p>
        <Button className={authButtonClass} disabled={busy} onClick={() => void open()}>{t("nativeSignInOpen")}</Button>
      </div>
    </AuthShell>
  );
}
