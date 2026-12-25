"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronsUpDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { AccountMenu, AccountMenuItem, AccountMenuLink, AccountMenuSeparator } from "@/components/account-menu";
import { OrgAvatar } from "@/components/org-avatar";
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
    const list = listOfPage(pathname);
    if (list) router.replace(list);
    workbench.refresh();
    const picked = workbench.organizations.find((org) => org.id === organizationId);
    if (picked) toast.success(t("orgSwitched", { name: picked.name }));
  }

  return (
    <AccountMenu
      open={open}
      onOpenChange={setOpen}
      label={t("orgSwitcherLabel")}
      side="bottom"
      align="start"
      sideOffset={4}
      popupClassName="flex w-[var(--anchor-width)] min-w-56 flex-col overflow-hidden"
      trigger={
        <button
          type="button"
          className="flex h-[42px] w-full items-center gap-2.5 border-b border-sidebar-border px-1.5 pb-3.5 text-left outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          aria-label={t("orgSwitcherLabel")}
          title={label}
        >
          <WakaMark className="size-7 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[15px] leading-tight font-semibold text-foreground">{t("appName")}</span>
            {current ? <span className="truncate text-xs leading-tight text-muted-foreground">{current.name}</span> : null}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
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
                className="px-2 py-1.5"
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
