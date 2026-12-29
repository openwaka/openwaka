"use client";

import * as React from "react";
import { Check, ChevronDown } from "lucide-react";
import { EntryLink } from "@/components/landing/entry-link";
import { PRIMARY_BUTTON } from "@/components/landing/palette";
import { DEFAULT_TEAM_TIER_ID, type PricingTierId } from "@/components/landing/pricing-copy";

export type PricingTierOption = {
  id: PricingTierId;
  /** Formatted monthly price without suffix, e.g. "$50". */
  price: string;
  /** Inline billing cadence suffix, e.g. "/mo". */
  perMonth: string;
  /** Full monthly credit line shown under the large price, e.g. "40,000 credits / month". */
  creditsPerMonth: string;
  /** Concise credit label inside each radio option, e.g. "40,000 credits". */
  creditsShort: string;
  /** Primary button copy when signed out, carrying the selected price. */
  ctaStart: string;
  /** Primary button copy when signed in, carrying the selected price. */
  ctaSignedIn: string;
};

/** A disclosure over a radio group. Arrow keys preview the price and keep focus on the chosen tier. */
export function PricingTierPicker({
  label,
  options,
  defaultTier = DEFAULT_TEAM_TIER_ID,
  accessNotice,
}: {
  label: string;
  options: readonly PricingTierOption[];
  defaultTier?: PricingTierId;
  accessNotice?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const root = React.useRef<HTMLDivElement>(null);
  const group = React.useRef<HTMLDivElement>(null);
  const groupId = React.useId();
  const initialIndex = Math.max(0, options.findIndex((option) => option.id === defaultTier));
  const [selectedId, setSelectedId] = React.useState<PricingTierId>(options[initialIndex]?.id ?? DEFAULT_TEAM_TIER_ID);
  const buttonRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const selected = options.find((option) => option.id === selectedId) ?? options[0];

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  // The trigger can be the last visible row on a laptop. Reveal the choices before moving keyboard focus.
  React.useLayoutEffect(() => {
    if (open) group.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const selectIndex = React.useCallback(
    (index: number) => {
      const next = options[index];
      if (!next) return;
      setSelectedId(next.id);
      buttonRefs.current[index]?.focus();
    },
    [options],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = options.length;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      selectIndex((index + 1) % count);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      selectIndex((index - 1 + count) % count);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectIndex(count - 1);
    }
  };

  return (
    <div className="plan-actions">
      <p className="plan-price" aria-live="polite" aria-atomic="true">
        {selected.price} <span>{selected.perMonth}</span>
      </p>
      <div className="relative" ref={root}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
          }
        }}>
        <button type="button" className="plan-terms" ref={trigger} aria-expanded={open} aria-controls={groupId}
          onClick={() => setOpen(!open)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            setOpen(true);
            requestAnimationFrame(() => buttonRefs.current[options.indexOf(selected)]?.focus());
          }}>
          {selected.creditsPerMonth}
          <ChevronDown size={18} aria-hidden className={open ? "rotate-180" : ""} />
        </button>
        <div id={groupId} ref={group} hidden={!open} role="radiogroup" aria-label={label} className="tier-list">
          {options.map((option, index) => (
            <button key={option.id} type="button" role="radio"
              aria-checked={option.id === selected.id} tabIndex={option.id === selected.id ? 0 : -1}
              ref={(node) => { buttonRefs.current[index] = node; }}
              onKeyDown={(event) => handleKeyDown(event, index)}
              onClick={() => { setSelectedId(option.id); close(); }}>
              <Check size={15} aria-hidden className={option.id === selected.id ? "" : "invisible"} />
              {option.creditsShort}
              <strong>{option.price}</strong>
            </button>
          ))}
        </div>
      </div>

      {accessNotice ? <p className="access-team-notice">{accessNotice}</p> : <EntryLink
        placement="pricing"
        target={`/billing?tier=${selected.id}`}
        className={`h-11 w-full px-5 text-[15.5px] tabular-nums ${PRIMARY_BUTTON}`}
        start={selected.ctaStart}
        openConsole={selected.ctaSignedIn}
        arrow={false}
      />}
    </div>
  );
}
