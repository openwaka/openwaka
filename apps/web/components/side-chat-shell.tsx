"use client";

import * as React from "react";
import { ChevronLeft, X } from "lucide-react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { hasHigherOverlay } from "@/lib/unified-goals";

/**
 * Viewport breakpoint (px) where the right side chat switches from full-screen takeover to docked split pane.
 * Below 1100px (phones, portrait tablets, and 1024px windows where the sidebar may be expanded), the left list
 * would become too cramped beside a 400–680px side chat, so the panel takes the full viewport with a top-left Back button.
 */
const SIDE_CHAT_SPLIT_MEDIA = "(min-width: 1100px)";

/** Reusable hook tracking whether the viewport is wide enough for side-by-side split view. */
export function useSideChatSplit(): boolean {
  return React.useSyncExternalStore(
    (listen) => {
      if (typeof window === "undefined") return () => {};
      const mql = window.matchMedia(SIDE_CHAT_SPLIT_MEDIA);
      mql.addEventListener("change", listen);
      return () => mql.removeEventListener("change", listen);
    },
    () => (typeof window === "undefined" ? true : window.matchMedia(SIDE_CHAT_SPLIT_MEDIA).matches),
    () => true,
  );
}

/**
 * Generic docked right-side conversation shell shared across Goals side chat (2a) and upcoming new-goal / task
 * side-chat flows (2b, 2c).
 * - Desktop (`>= 1100px`): docked right panel (`400px–680px`), header shows title + optional subtitle + Close (`X`).
 * - Narrow / medium (`< 1100px`): full-viewport overlay (`z-45`, below `z-50` sub-dialogs/menus), header shows
 *   top-left Back (`←`) + title + optional subtitle.
 * - Keeps bottom toasts centered in the left pane on desktop so they never cover the side chat.
 */
export function SideChatShell({
  title,
  subtitle,
  onTitleClick,
  titleButtonLabel,
  onClose,
  closeLabel,
  backLabel,
  ariaLabel,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  onTitleClick?: () => void;
  titleButtonLabel?: string;
  onClose: () => void;
  closeLabel: string;
  backLabel: string;
  ariaLabel: string;
  children: React.ReactNode;
}) {
  const split = useSideChatSplit();

  // Keep page-level bottom toasts centered over the left pane on desktop so they never cover the right side chat.
  React.useEffect(() => {
    if (!split) return;
    const root = document.documentElement;
    const update = () => {
      const width = Math.min(680, Math.max(400, window.innerWidth * 0.4));
      const leftCenter = Math.round((window.innerWidth - width) / 2);
      root.style.setProperty("--composer-center", `${leftCenter}px`);
    };
    update();
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      root.style.removeProperty("--composer-center");
    };
  }, [split]);

  // On narrow/medium screens where the side chat sits full-screen above the page/modal, Esc closes the side chat
  // when no higher dialog/menu/autocomplete is open.
  const closeEvent = React.useEffectEvent(onClose);
  React.useEffect(() => {
    if (split) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (hasHigherOverlay(null)) return;
      event.preventDefault();
      closeEvent();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [split]);

  const titleContent = (
    <span className="block min-w-0">
      <span className="block truncate text-sm leading-5 font-semibold text-foreground">{title}</span>
      {subtitle ? <span className="block truncate text-xs leading-4 text-muted-foreground">{subtitle}</span> : null}
    </span>
  );

  return (
    <section
      role="region"
      aria-label={ariaLabel}
      data-slot="goals-side-chat"
      data-mode={split ? "split" : "fullscreen"}
      className={cn(
        "fixed inset-y-0 right-0 flex flex-col bg-background",
        split
          ? "z-40 w-[clamp(400px,40vw,680px)] border-l border-border"
          : "inset-0 z-45 w-full",
      )}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-border bg-background px-4 py-3">
        {!split ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={backLabel}
            className="-ml-1 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
          >
            <ChevronLeft aria-hidden className="size-5" strokeWidth={1.8} />
          </Button>
        ) : null}

        <div className="min-w-0 flex-1">
          {onTitleClick ? (
            <button
              type="button"
              onClick={onTitleClick}
              aria-label={titleButtonLabel}
              className="-mx-1.5 -my-1 block w-full min-w-0 rounded-md px-1.5 py-1 text-left transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {titleContent}
            </button>
          ) : (
            <div className="min-w-0">{titleContent}</div>
          )}
        </div>

        {split ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={closeLabel}
            className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
          >
            <X aria-hidden className="size-4" strokeWidth={1.8} />
          </Button>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>
    </section>
  );
}
