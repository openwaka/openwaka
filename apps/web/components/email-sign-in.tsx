"use client";

import { signInStarted, signInFailed } from "@/lib/analytics/access-flow";

import { useId, useState, type ComponentProps, type FormEvent } from "react";

import { AuthTitle, authButtonClass, authInputClass } from "@/components/auth-shell";
import { EmailCodeSignIn, LegalNotice } from "@/components/email-code-sign-in";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth/client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { browserTimeZone } from "@/lib/time-zone";

type Props = ComponentProps<typeof EmailCodeSignIn> & { passwordSignIn: boolean };

export function EmailSignIn({ passwordSignIn, ...props }: Props) {
  return passwordSignIn ? <PasswordSignIn {...props} /> : <EmailCodeSignIn {...props} />;
}

function PasswordSignIn({ title, above, initialEmail = "", lockEmail, autoFocusEmail, legal, onSignedIn }: Omit<Props, "passwordSignIn">) {
  const { locale, t } = useLocale();
  const emailId = useId();
  const passwordId = useId();
  const [signUp, setSignUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email")).trim().toLowerCase();
    const password = String(data.get("password"));
    const timeZone = browserTimeZone();
    const fallback = signUp ? "loginPasswordSignUpError" : "loginPasswordSignInError";
    try {
      signInStarted("password", signUp);
      const result = signUp
        ? await authClient.signUp.email({ email, password, name: email.split("@")[0], locale, ...(timeZone ? { timeZone } : {}) })
        : await authClient.signIn.email({ email, password });
      if (result.error) {
        signInFailed("password", "submit", result.error);
        const key = errorCopyKey(result.error.code);
        setError(key === "errorGeneric" ? fallback : key);
      } else await onSignedIn();
    } catch {
      setError(fallback);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-7">
      <AuthTitle>{title}</AuthTitle>
      {above}
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <div className="grid gap-2">
          <label className="text-[13px] font-medium" htmlFor={emailId}>{t("loginEmailLabel")}</label>
          <Input id={emailId} className={authInputClass} name="email" type="email" autoComplete="email" defaultValue={initialEmail} readOnly={lockEmail} autoFocus={autoFocusEmail} required />
        </div>
        <div className="grid gap-2">
          <label className="text-[13px] font-medium" htmlFor={passwordId}>{t("loginPasswordLabel")}</label>
          <Input id={passwordId} className={authInputClass} name="password" type="password" autoComplete={signUp ? "new-password" : "current-password"} minLength={signUp ? 12 : undefined} maxLength={128} required />
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{t(error)}</p> : null}
        <Button className={authButtonClass} type="submit" disabled={busy}>{t(signUp ? "loginCreateAccount" : "loginPasswordSignIn")}</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { setSignUp(!signUp); setError(null); }}>
          {t(signUp ? "loginHaveAccount" : "loginNeedAccount")}
        </Button>
      </form>
      {legal ? <LegalNotice legal={legal} /> : null}
    </div>
  );
}
