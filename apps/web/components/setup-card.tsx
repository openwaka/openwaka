"use client";

import * as React from "react";
import Link from "next/link";
import { X } from "lucide-react";

import { useSidebar } from "@/components/ui/sidebar";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useLocale } from "@/lib/i18n";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { parseSetupProgress, setupCard } from "@/lib/setup-progress";

const SETUP_HREF = "/setup";
const dismissedKey = (orgId: string) => `waka:setup-card-dismissed:${orgId}`;

/**
 * The sidebar's way back to the setup page for a member who has not linked a chat app yet (`setupCard` in
 * lib/setup-progress.ts), with the setup page's steps done so far. Dismissed per team in this browser. The progress is
 * read again on each page change while the card shows, so it goes away once a chat app is linked.
 */
export function SetupCard({ pathname }: { pathname: string }) {
  const { t } = useLocale();
  const { setOpenMobile } = useSidebar();
  const { orgId } = useWorkbenchOrg();
  const warm = useWarmLink(SETUP_HREF);
  const [dismissed, setDismissed] = React.useState(true);

  React.useEffect(() => {
    let stored: string | null = null;
    try {
      stored = orgId ? window.localStorage.getItem(dismissedKey(orgId)) : "1";
    } catch {}
    const timer = window.setTimeout(() => setDismissed(stored === "1"));
    return () => window.clearTimeout(timer);
  }, [orgId]);

  const { data, reload } = useOrgResource(orgId && !dismissed ? orgResources.setup(orgId) : null);
  const progress = data ? parseSetupProgress(data) : null;
  const card = progress ? setupCard(progress) : null;

  const shown = Boolean(card);
  const seenPath = React.useRef(pathname);
  React.useEffect(() => {
    if (seenPath.current === pathname) return;
    seenPath.current = pathname;
    if (shown) void reload();
  }, [pathname, shown, reload]);

  if (!card || !orgId || pathname === SETUP_HREF) return null;

  function dismiss() {
    setDismissed(true);
    try {
      if (orgId) window.localStorage.setItem(dismissedKey(orgId), "1");
    } catch {}
  }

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
      </Link>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t("setupCardDismiss")}
        className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
