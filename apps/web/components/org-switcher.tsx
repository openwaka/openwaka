"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronsUpDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { cn } from "cn";
import { AccountMenu, AccountMenuItem, AccountMenuLink, AccountMenuSeparator } from "@/components/account-menu";
import { OrgAvatar } from "@/components/org-avatar";
import { RAIL_BLOCK, useNavRows, useRail } from "@/components/sidebar-rail";
import { useSidebar } from "@/components/ui/sidebar";
import { WakaMark } from "@/components/waka-mark";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { authClient } from "@/lib/auth/client";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { listOfPage } from "@/lib/org-link";

function roleKey(role: string): TranslationKey {
  if (role === "admin") return "orgsRoleAdmin";
  return "orgsRoleMember";
}

/**
 * The team menu at the top of the sidebar lists memberships and checks the current team. Team creation, when the
 * deployment accepts another team, and account management follow the list.
 */
export function OrgSwitcher() {
  const { t } = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const rows = useNavRows();
  const { iconsOnly } = useRail();
  const workbench = useWorkbenchOrg();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const current = workbench.organizations.find((org) => org.id === workbench.orgId) ?? null;
  const label = current?.name ?? t("orgSwitcherLabel");

  function closeMobile() {
    setOpenMobile(false);
  }

  async function onPick(organizationId: string) {
    if (busyId) return;
    if (organizationId === workbench.orgId) {
      setOpen(false);
      return;
    }
    setBusyId(organizationId);
    const result = await authClient.organization.setActive({ organizationId });
    setBusyId(null);
    if (result.error) {
      toast.error(t("accountErrorSwitch"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    setOpen(false);
    trackProductEvent("waka_team_switched", { org_id: organizationId, entry_point: "switcher", team_count: workbench.organizations.length });
    closeMobile();
    // A folder on Files is in the address too, and the other team may not have it.
    const list = pathname === "/files" ? pathname : listOfPage(pathname);
    if (list) router.replace(list);
    // A conversation belongs to one team, so the other one opens with its main chat.
    else if (pathname === "/chat" && window.location.search) window.history.replaceState(null, "", "/chat");
    workbench.refresh();
    const picked = workbench.organizations.find((org) => org.id === organizationId);
    if (picked) toast.success(t("orgSwitched", { name: picked.name }));
  }

  return (
    <AccountMenu
      open={open}
      onOpenChange={setOpen}
      label={t("orgSwitch")}
      side={rows ? "bottom" : "right"}
      align="start"
      sideOffset={rows ? 4 : 12}
      popupClassName={cn("flex flex-col overflow-hidden", rows ? "w-[var(--anchor-width)] min-w-56" : "w-60")}
      trigger={
        <button
          type="button"
          className={cn("hover:bg-accent data-popup-open:bg-accent", rows
            ? "flex w-full items-center gap-2 rounded-md p-1.5 text-left outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            : cn(RAIL_BLOCK, "gap-1 py-1.5"))}
          aria-label={current ? t("orgSwitchNamed", { name: current.name }) : t("orgSwitch")}
          title={label}
        >
          <WakaMark className="size-7 shrink-0" />
          {rows ? (
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-md leading-5 font-semibold text-foreground">{t("appName")}</span>
              {current ? <span className="truncate text-xs text-muted-foreground">{current.name}</span> : null}
            </span>
          ) : iconsOnly ? null : (
            <span className="flex max-w-full items-center gap-0.5 px-0.5">
              <span className="truncate font-medium text-foreground">{current?.name ?? t("appName")}</span>
              <ChevronsUpDown className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            </span>
          )}
          {rows ? <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : null}
        </button>
      }
    >
      {workbench.organizations.length > 0 ? (
        <div
          data-testid="org-switcher-list"
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
        >
          {workbench.organizations.map((org) => {
            const active = org.id === workbench.orgId;
            return (
              <AccountMenuItem
                key={org.id}
                className="min-h-11"
                disabled={Boolean(busyId)}
                closeOnClick={false}
                onClick={() => void onPick(org.id)}
              >
                <OrgAvatar orgId={org.id} name={org.name} logo={org.logo} className="size-7 rounded-sm text-xs" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{org.name}</span>
                  <span className="block text-xs text-muted-foreground">{t(roleKey(org.role))}</span>
                </span>
                {busyId === org.id ? (
                  <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                ) : active ? (
                  <Check className="size-4 shrink-0" aria-hidden />
                ) : (
                  <span className="size-4 shrink-0" />
                )}
              </AccountMenuItem>
            );
          })}
        </div>
      ) : null}
      <div className="shrink-0">
        {workbench.organizations.length > 0 ? <AccountMenuSeparator /> : null}
        {workbench.canCreateTeam ? (
          <AccountMenuLink render={<Link href="/onboarding/org" />} onClick={closeMobile}>
            {t("orgCreateLink")}
          </AccountMenuLink>
        ) : null}
        <AccountMenuLink render={<Link href="/account" />} onClick={closeMobile}>
          {t("orgManageLink")}
        </AccountMenuLink>
      </div>
    </AccountMenu>
  );
}
