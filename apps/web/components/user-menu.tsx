"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, Settings } from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { AccountMenu, AccountMenuGroup, AccountMenuItem, AccountMenuLink, AccountMenuSeparator } from "@/components/account-menu";
import { PersonAvatar } from "@/components/person-avatar";
import { RAIL_BLOCK, RailLink, useNavRows } from "@/components/sidebar-rail";
import { useSidebar } from "@/components/ui/sidebar";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { authClient } from "@/lib/auth/client";
import { useSwitchLocale } from "@/hooks/use-switch-locale";
import { useLocale } from "@/lib/i18n";
import { billingCopy } from "@/lib/billing-copy";
import { formatCredits } from "@/lib/credits";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { Skeleton } from "@/components/ui/skeleton";
import { LOCALES, LOCALE_LABELS } from "@/lib/locale";
import { visibleEmail } from "@/lib/utils";

/** The sidebar footer: settings and the account menu (who is signed in, team credits, profile, language and sign-out). The drawer and the full sidebar have them side by side. Fetch credits on open only when billing is enabled. */
export function UserMenu({ settingsActive, creditUsd }: { settingsActive: boolean; creditUsd?: string }) {
  const { locale, t } = useLocale();
  const switchLocale = useSwitchLocale();
  const { isMobile, setOpenMobile } = useSidebar();
  const rows = useNavRows();
  const workbench = useWorkbenchOrg();
  const session = authClient.useSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const user = session.data?.user;
  const email = visibleEmail(user?.email);
  const label = user?.name?.trim() || email || t("navAccount");
  // Admins enter settings on the Members page, or on Team while setup still locks Members. Other members manage their own profile.
  const settingsHref = workbench.role !== "admin" ? "/account" : workbench.setupRequired ? "/team" : "/members";
  const warmSettings = useWarmLink(settingsHref);
  // The balance alone, without Stripe. A failed read shows no number rather than a lasting placeholder.
  const billing = useOrgResource(creditUsd && open && workbench.orgId ? orgResources.billingBalance(workbench.orgId) : null);
  const available = typeof billing.data?.availableMicros === "string" ? billing.data.availableMicros : undefined;
  const balance = available ?? (typeof billing.data?.balanceMicros === "string" ? billing.data.balanceMicros : undefined);

  async function onSignOut() {
    if (busy) return;
    setBusy(true);
    const result = await authClient.signOut();
    setBusy(false);
    if (result.error) {
      toast.error(t("accountErrorSignOut"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    setOpen(false);
    setOpenMobile(false);
    window.location.assign("/login");
  }

  const menu = (
    <AccountMenu
      open={open}
      onOpenChange={setOpen}
      label={t("userMenuLabel")}
      side={rows ? "top" : "right"}
      align={rows ? "start" : "end"}
      sideOffset={rows ? 6 : 12}
      popupClassName="w-56"
      trigger={
        <button
          type="button"
          aria-label={t("userMenuLabel")}
          className={cn(rows && !isMobile ? "h-9" : "h-11", "hover:bg-accent data-popup-open:bg-accent", rows
            ? "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            : cn(RAIL_BLOCK, "justify-center"))}
        >
          <PersonAvatar id={user?.id ?? label} label={label} className={rows && !isMobile ? "size-7 text-xs" : "size-8 text-sm"} />
          {rows ? <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{label}</span> : null}
        </button>
      }
    >
      <AccountMenuGroup label={
        <>
          <PersonAvatar id={user?.id ?? label} label={label} className="size-8 text-sm" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{label}</span>
            {email && email !== label ? <span className="block truncate text-xs text-muted-foreground" title={email}>{email}</span> : null}
          </span>
        </>
      }>
        <AccountMenuSeparator />
        {creditUsd ? (
          <>
            <AccountMenuLink render={<Link href="/billing" />} onClick={() => setOpenMobile(false)}>
              <span className="flex-1 text-muted-foreground">{available !== undefined ? t("billingBalance") : billingCopy(locale).credits}</span>
              {balance !== undefined
                ? <span className="font-semibold text-foreground tabular-nums">{formatCredits(balance, locale, creditUsd)}</span>
                : billing.error ? null : <Skeleton className="h-4 w-12" />}
            </AccountMenuLink>
            <AccountMenuSeparator />
          </>
        ) : null}
        <AccountMenuLink render={<Link href="/account" />} onClick={() => setOpenMobile(false)}>
          {t("navAccount")}
        </AccountMenuLink>
      </AccountMenuGroup>
      <AccountMenuSeparator />
      {LOCALES.map((value) => (
        <AccountMenuItem key={value} disabled={session.isPending} onClick={() => void switchLocale(value)}>
          <span className="flex-1">{LOCALE_LABELS[value]}</span>
          {locale === value ? <Check className="size-4" aria-hidden="true" /> : null}
        </AccountMenuItem>
      ))}
      <AccountMenuSeparator />
      <AccountMenuItem closeOnClick={false} disabled={busy} onClick={() => void onSignOut()}>
        {busy ? t("accountSigningOut") : t("accountSignOut")}
      </AccountMenuItem>
    </AccountMenu>
  );

  if (!rows) {
    return (
      <>
        <RailLink href={settingsHref} icon={Settings} name={t("navSettings")} short={t("navSettingsShort")} isActive={settingsActive} {...warmSettings} />
        {menu}
      </>
    );
  }
  return (
    <div className="flex items-center gap-0.5">
      {menu}
      <Link
        href={settingsHref}
        onClick={() => setOpenMobile(false)}
        {...warmSettings}
        aria-label={t("navSettings")}
        aria-current={settingsActive ? "page" : undefined}
        className={cn(
          "flex shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
          isMobile ? "size-11" : "size-9",
          settingsActive && "bg-sidebar-accent text-foreground hover:bg-sidebar-accent",
        )}
      >
        <Settings className="size-[18px]" strokeWidth={1.7} aria-hidden />
      </Link>
    </div>
  );
}
