"use client";

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";

import { useCredits } from "@/components/starter-reward";
import { useSidebar } from "@/components/ui/sidebar";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useLocale } from "@/lib/i18n";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { parseSetupProgress, setupCard } from "@/lib/setup-progress";

export const SETUP_HREF = "/setup";
const dismissedKey = (orgId: string) => `waka:setup-card-dismissed:${orgId}`;

/**
 * The member's setup progress for the shell: the sidebar card and, with billing on, new starter credits. Read again on each
 * page change while a step or a credit stage is still open. The setup page reads its own.
 */
export function useSetupStatus(pathname: string, billing: boolean) {
  const { orgId } = useWorkbenchOrg();
  const [dismissed, setDismissed] = React.useState(true);

  React.useEffect(() => {
    let stored: string | null = null;
    try {
      stored = orgId ? window.localStorage.getItem(dismissedKey(orgId)) : "1";
    } catch {}
    const timer = window.setTimeout(() => setDismissed(stored === "1"));
    return () => window.clearTimeout(timer);
  }, [orgId]);

  const wanted = orgId && pathname !== SETUP_HREF && (billing || !dismissed);
  const { data, reload } = useOrgResource(wanted ? orgResources.setup(orgId) : null);
  const progress = React.useMemo(() => (data ? parseSetupProgress(data) : null), [data]);
  const card = progress && !dismissed ? setupCard(progress) : null;

  const open = Boolean(card) || Boolean(progress?.rewards?.some(({ unlockedAt }) => !unlockedAt));
  const seenPath = React.useRef(pathname);
  React.useEffect(() => {
    if (seenPath.current === pathname) return;
    seenPath.current = pathname;
    if (open) void reload();
  }, [pathname, open, reload]);

  function dismiss() {
    setDismissed(true);
    try {
      if (orgId) window.localStorage.setItem(dismissedKey(orgId), "1");
    } catch {}
  }

  return { card, rewards: progress?.rewards ?? null, dismiss };
}

/** The sidebar's way back to the setup page while a step is left (`setupCard` in lib/setup-progress.ts). Hidden per team in this browser. */
export function SetupCard({ card, onDismiss }: { card: NonNullable<ReturnType<typeof setupCard>>; onDismiss(): void }) {
  const { t } = useLocale();
  const { setOpenMobile } = useSidebar();
  const { setupRequired } = useWorkbenchOrg();
  const warm = useWarmLink(SETUP_HREF);
  const format = useCredits();

  return (
    <div className="relative mx-3 mb-3 rounded-xl border border-sidebar-border bg-card">
      <Link
        href={SETUP_HREF}
        onClick={() => setOpenMobile(false)}
        className="block space-y-2 rounded-xl p-3 pr-9 outline-hidden hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
        {...warm}
      >
        <span className="flex items-baseline justify-between gap-2 text-[13px]">
          <span className="font-medium text-foreground">{t("setupCardTitle")}</span>
          <span className="text-muted-foreground tabular-nums">{card.done}/{card.total}</span>
        </span>
        <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-primary" style={{ width: `${(card.done / card.total) * 100}%` }} />
        </span>
        {card.locked > 0 ? <span className="block text-xs font-medium text-primary tabular-nums">{t("setupCardLocked", { credits: format(card.locked) })}</span> : null}
      </Link>
      {setupRequired ? null : (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t("setupCardDismiss")}
          className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      )}
    </div>
  );
}
