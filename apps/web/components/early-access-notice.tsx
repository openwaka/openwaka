"use client";

import Link from "next/link";
import { AuthShell, AuthTitle, authButtonClass } from "./auth-shell";
import { SlackRefusedNotice } from "./slack-refused-notice";
import { buttonVariants } from "./ui/button";
import { earlyAccessCopy } from "@/lib/early-access-copy";
import { APPLY_PATH } from "@/lib/early-access-config";
import { useLocale } from "@/lib/i18n";
import { localePrefix } from "@/i18n/routing";

export function EarlyAccessNotice({ state }: { state: "blocked" | "pending" | "expired" | "broken" }) {
  const { locale } = useLocale();
  const c = earlyAccessCopy[locale];
  return <AuthShell account={state !== "broken"}>
    <div className="flex flex-col gap-6">
      <SlackRefusedNotice />
      <AuthTitle>{state === "broken" ? c.broken : state === "expired" ? c.expiredTitle : c.blockedTitle}</AuthTitle>
      <p className="text-md text-muted-foreground">{state === "broken" ? c.brokenDetail : state === "expired" ? c.expired : state === "pending" ? c.pending : c.blocked}</p>
      {state !== "broken" && <p className="text-md text-muted-foreground">{c.promise}</p>}
      <Link className={buttonVariants({ className: authButtonClass })} href={`${localePrefix(locale)}${APPLY_PATH}`}>{c.apply}</Link>
      {state === "broken" ? <Link className="text-primary underline" href="/login">{c.signIn}</Link> : <div className="border-t pt-6"><h2 className="font-medium">{c.colleague}</h2><p className="mt-2 text-sm text-muted-foreground">{c.invitation}</p></div>}
    </div>
  </AuthShell>;
}
