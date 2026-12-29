"use client";

import * as React from "react";
import Link from "next/link";
import { Popover } from "@base-ui/react/popover";
import { cn } from "cn";
import { X } from "lucide-react";

import { RAIL_BLOCK, useRail } from "@/components/sidebar-rail";
import { useCredits } from "@/components/starter-reward";
import { buttonVariants } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { useWarmLink, useWorkbenchOrg } from "@/components/workbench-state";
import { useLocale } from "@/lib/i18n";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { parseSetupProgress, setupCard } from "@/lib/setup-progress";

export const SETUP_HREF = "/setup";
const dismissedKey = (orgId: string) => `waka:setup-card-dismissed:${orgId}`;

/**
 * The member's setup progress for the shell: the way back to setup and, with billing on, new starter credits. Read again on each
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

type SetupCardProps = { card: NonNullable<ReturnType<typeof setupCard>>; onDismiss(): void };

/** The narrow sidebar's way back to the setup page: the steps done as a ring, and the details beside it on a click. */
export function SetupEntry({ card, onDismiss }: SetupCardProps) {
  const { iconsOnly } = useRail();
  const { t } = useLocale();
  const [open, setOpen] = React.useState(false);
  const next = React.useRef<HTMLAnchorElement>(null);
  const { setupRequired } = useWorkbenchOrg();
  const warm = useWarmLink(SETUP_HREF);
  const format = useCredits();
  const steps = { done: card.done, total: card.total };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={t("setupNavLabel", steps)}
        className={cn(RAIL_BLOCK, "gap-1 border border-sidebar-border bg-card py-1.5 font-medium text-foreground hover:bg-accent data-popup-open:bg-accent")}
      >
        <span className="relative flex size-8 items-center justify-center font-semibold tabular-nums">
          <svg aria-hidden viewBox="0 0 32 32" fill="none" strokeWidth="3" className="absolute inset-0 -rotate-90">
            <circle cx="16" cy="16" r="13.5" className="stroke-border" />
            {card.done ? <circle cx="16" cy="16" r="13.5" pathLength={card.total} strokeDasharray={`${card.done} ${card.total}`} strokeLinecap="round" className="stroke-primary" /> : null}
          </svg>
          <span className="relative">{card.done}/{card.total}</span>
        </span>
        {iconsOnly ? null : <span>{t("setupNav")}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="right" align="end" sideOffset={12} collisionPadding={8} className="isolate z-50">
          <Popover.Popup initialFocus={next} className="flex w-64 flex-col gap-3 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-overlay outline-none">
            <div className="flex items-center gap-2">
              <Popover.Title className="flex-1 text-sm font-medium">{t("setupCardTitle")}</Popover.Title>
              <span className="text-2sm text-muted-foreground tabular-nums">{t("setupCardDone", steps)}</span>
              {setupRequired ? null : <DismissButton onDismiss={onDismiss} />}
            </div>
            <SetupBar card={card} />
            {card.locked > 0 ? <p className="text-xs font-medium text-primary tabular-nums dark:text-sidebar-selected-foreground">{t("setupCardLocked", { credits: format(card.locked) })}</p> : null}
            <Link ref={next} href={SETUP_HREF} onClick={() => setOpen(false)} className={buttonVariants({ size: "sm", className: "text-sm" })} {...warm}>{t("setupContinue")}</Link>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SetupBar({ card }: Pick<SetupCardProps, "card">) {
  return (
    <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-muted">
      <span className="block h-full rounded-full bg-primary" style={{ width: `${(card.done / card.total) * 100}%` }} />
    </span>
  );
}

function DismissButton({ onDismiss, className }: Pick<SetupCardProps, "onDismiss"> & { className?: string }) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      onClick={onDismiss}
      aria-label={t("setupCardDismiss")}
      className={cn("flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring", className)}
    >
      <X aria-hidden className="size-3.5" />
    </button>
  );
}

/** The drawer's way back to the setup page while a step is left (`setupCard` in lib/setup-progress.ts). Hidden per team in this browser. */
export function SetupCard({ card, onDismiss }: SetupCardProps) {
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
        <SetupBar card={card} />
        {card.locked > 0 ? <span className="block text-xs font-medium text-primary tabular-nums dark:text-sidebar-selected-foreground">{t("setupCardLocked", { credits: format(card.locked) })}</span> : null}
      </Link>
      {setupRequired ? null : <DismissButton onDismiss={onDismiss} className="absolute top-2 right-2" />}
    </div>
  );
}
