"use client";

import { LocalePicker } from "@/components/locale-picker";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { PersonAvatar } from "@/components/person-avatar";
import { WakaMark } from "@/components/waka-mark";
import { authClient } from "@/lib/auth/client";
import { useSwitchLocale } from "@/hooks/use-switch-locale";
import { useLocale } from "@/lib/i18n";
import { visibleEmail } from "@/lib/utils";
import { cn } from "cn";

/**
 * Single-column layout for sign-in, team creation and selection, invitations and 404 pages. Omit the workbench
 * sidebar.
 * Show the Waka mark at top left. When account is true, show the current email and sign-out action at top right.
 * headerEnd puts something else there. wide fits checkout's two columns.
 */
export function AuthShell({ children, account = false, headerEnd, wide = false }: {
  children: React.ReactNode; account?: boolean; headerEnd?: React.ReactNode; wide?: boolean;
}) {
  const { locale } = useLocale();
  const switchLocale = useSwitchLocale();

  return (
    <div className="flex min-h-svh flex-col overflow-x-hidden bg-background text-foreground">
      <header className="flex items-center justify-between gap-3 p-4 sm:px-7 sm:py-5">
        <Link href="/" className="flex items-center gap-2.5 text-[15px] font-semibold">
          <WakaMark className="size-[26px]" />
          Setall
        </Link>
        {account ? <AuthAccount /> : headerEnd}
      </header>
      <main className={cn("flex flex-1 justify-center px-4 pb-12 sm:pt-[88px]", wide ? "pt-4 sm:px-7" : "pt-10")}>
        <div className={cn("w-full", wide ? "max-w-[880px]" : "max-w-[400px]")}>{children}</div>
      </main>
      <footer className="flex justify-center px-4 pb-8">
        <LocalePicker locale={locale} onChange={(next) => void switchLocale(next)} />
      </footer>
    </div>
  );
}

/** Current account in the top right: avatar and email, which open the profile, and sign-out. */
function AuthAccount() {
  const { t } = useLocale();
  const router = useRouter();
  const { data: session } = authClient.useSession();
  const [signingOut, setSigningOut] = useState(false);
  const user = session?.user;
  if (!user) return null;

  async function onSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    const result = await authClient.signOut();
    setSigningOut(false);
    if (result.error) {
      toast.error(t("accountErrorSignOut"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    router.replace("/login");
    router.refresh();
  }

  return (
    <div className="flex min-w-0 items-center gap-3.5 text-[13px] text-muted-foreground">
      <Link href="/account" title={t("accountTitle")} className="flex min-w-0 items-center gap-2 hover:text-foreground">
        <PersonAvatar id={user.id} label={user.name || visibleEmail(user.email)} className="size-6 text-[11px]" />
        <span className="truncate max-sm:hidden">{visibleEmail(user.email)}</span>
        <span className="sr-only">{t("accountTitle")}</span>
      </Link>
      <button
        type="button"
        className="shrink-0 font-medium text-foreground underline underline-offset-2 hover:text-primary disabled:opacity-50"
        disabled={signingOut}
        onClick={() => void onSignOut()}
      >
        {signingOut ? t("accountSigningOut") : t("accountSignOut")}
      </button>
    </div>
  );
}

/** Single-column page title with 28px semibold type and 28px of space below. */
export function AuthTitle({ children, className }: { children: React.ReactNode; className?: string }) {
  return <h1 className={cn("text-[28px] leading-tight font-semibold tracking-[-0.02em]", className)}>{children}</h1>;
}

/** Place a 13px label above the 44px input and any constraints in muted text below it. */
export function AuthField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-2">
      <span className="text-[13px] font-medium">{label}</span>
      {children}
      {hint ? <span className="text-[13px] text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

/** Single-column inputs and buttons use 15px type and a height of 44px. */
export const authInputClass = "h-11 px-3 text-[15px] md:text-[15px]";
export const authButtonClass = "h-11 w-full gap-2.5 text-[15px]";
