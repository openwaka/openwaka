"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { authButtonClass } from "@/components/auth-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import { continueAfterSignIn } from "@/lib/auth/after-sign-in";
import { authClient } from "@/lib/auth/client";
import { loginHref } from "@/lib/auth/post-auth-destination";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { cn } from "cn";

/**
 * When an invitation is missing or a join link has expired, offer signed-in users the same next step as /login,
 * creating a team before opening the overview if needed.
 * Someone signed out signs in and comes back, because the page then recognizes a member who already used the link.
 */
export function ContinueAfterSignInButton() {
  const { t } = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const { data: session, isPending } = authClient.useSession();
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  if (!session?.user) {
    return isPending ? null : (
      <Link href={loginHref(pathname)} className={cn(buttonVariants(), authButtonClass)}>
        {t("signedOutCta")}
      </Link>
    );
  }

  async function onContinue() {
    if (busy) return;
    setBusy(true);
    setErrorKey(null);
    const result = await continueAfterSignIn({ next: null });
    if (!result.ok) {
      setBusy(false);
      setErrorKey(result.errorKey);
      return;
    }
    router.replace(result.path);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      {errorKey ? (
        <p role="alert" className="text-sm text-destructive">
          {t(errorKey)}
        </p>
      ) : null}
      <Button className={authButtonClass} disabled={busy} aria-busy={busy} onClick={() => void onContinue()}>
        {t("loginContinue")}
      </Button>
    </div>
  );
}
