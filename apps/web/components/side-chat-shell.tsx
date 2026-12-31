"use client";

import * as React from "react";
import { createPortal } from "react-dom";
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

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const NON_CONTENT_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "TEMPLATE", "NEXT-ROUTE-ANNOUNCER"]);

function useHydrated(): boolean {
  return React.useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
}

/** Whether a direct child of `document.body` sits behind the fullscreen side chat and should be marked inert. */
function isCoveredBodySibling(el: Element, panel: HTMLElement): el is HTMLElement {
  if (!(el instanceof HTMLElement) || el === panel) return false;
  if (NON_CONTENT_TAGS.has(el.tagName)) return false;
  if (el.matches("[data-sonner-toaster]") || el.querySelector("[data-sonner-toaster]")) return false;
  // Base UI portals opened above the fullscreen side chat (menus, dialogs, tooltips) stay interactive;
  // the Goal Detail Modal sitting underneath carries `data-side-chat-underlay="true"` and MUST be inert.
  if (el.hasAttribute("data-base-ui-portal") && !el.querySelector('[data-side-chat-underlay="true"]')) return false;
  return true;
}

function visibleFocusables(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((el) => {
    if (el.closest("[inert], [hidden]")) return false;
    return el.getClientRects().length > 0;
  });
}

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
 *   top-left Back (`←`) + title + optional subtitle, with covered content marked inert + aria-hidden and Tab trapped.
 * - Always portaled into `document.body` so resizing across 1100px never remounts the active chat.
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
  const hydrated = useHydrated();
  const panelRef = React.useRef<HTMLElement | null>(null);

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

  // On narrow/medium screens where the side chat covers the full viewport, make covered content (app shell +
  // underlay modal) inert and hidden from assistive tech, move initial focus into the panel, and trap Tab/Esc.
  const closeEvent = React.useEffectEvent(onClose);
  React.useEffect(() => {
    if (split || !hydrated) return;
    const panel = panelRef.current;
    if (!panel) return;

    const saved = new Map<HTMLElement, { inert: boolean; ariaHidden: string | null }>();
    const syncInert = () => {
      for (const child of document.body.children) {
        if (!isCoveredBodySibling(child, panel)) continue;
        if (!saved.has(child)) {
          saved.set(child, { inert: child.inert, ariaHidden: child.getAttribute("aria-hidden") });
        }
        child.inert = true;
        child.setAttribute("aria-hidden", "true");
      }
    };
    syncInert();

    const observer = new MutationObserver(syncInert);
    observer.observe(document.body, { childList: true });

    if (!panel.contains(document.activeElement) && !hasHigherOverlay(null, { ignoreSideChatUnderlay: true })) {
      panel.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        if (hasHigherOverlay(null, { ignoreSideChatUnderlay: true })) return;
        event.preventDefault();
        closeEvent();
        return;
      }
      if (event.key === "Tab") {
        if (hasHigherOverlay(null, { ignoreSideChatUnderlay: true })) return;
        const focusables = visibleFocusables(panel);
        if (focusables.length === 0) {
          event.preventDefault();
          panel.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement;
        if (!active || !panel.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && (active === first || active === panel)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", onKeyDown);
      for (const [el, prev] of saved) {
        el.inert = prev.inert;
        if (prev.ariaHidden === null) el.removeAttribute("aria-hidden");
        else el.setAttribute("aria-hidden", prev.ariaHidden);
      }
    };
  }, [hydrated, split]);

  const titleContent = (
    <span className="block min-w-0">
      <span className="block truncate text-sm leading-5 font-semibold text-foreground">{title}</span>
      {subtitle ? <span className="block truncate text-xs leading-4 text-muted-foreground">{subtitle}</span> : null}
    </span>
  );

  if (!hydrated) return null;

  return createPortal(
    <section
      ref={panelRef}
      role="region"
      aria-label={ariaLabel}
      tabIndex={-1}
      data-slot="goals-side-chat"
      data-mode={split ? "split" : "fullscreen"}
      className={cn(
        "fixed inset-y-0 right-0 flex flex-col bg-background outline-none",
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
    </section>,
    document.body,
  );
}
