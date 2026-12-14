"use client";

import * as React from "react";
import { EntryLink } from "@/components/landing/entry-link";
import { MUTED, PRIMARY_BUTTON } from "@/components/landing/palette";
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

/**
 * Zero-dependency interactive Team tier selector for `/pricing`.
 * Uses semantic radiogroup/radio semantics with roving tabindex and arrow-key navigation so the landing bundle stays
 * free of Base UI overlays (`lib/landing-bundle.test.ts`).
 */
export function PricingTierPicker({
  label,
  options,
  defaultTier = DEFAULT_TEAM_TIER_ID,
}: {
  label: string;
  options: readonly PricingTierOption[];
  defaultTier?: PricingTierId;
}) {
  const initialIndex = Math.max(0, options.findIndex((option) => option.id === defaultTier));
  const [selectedId, setSelectedId] = React.useState<PricingTierId>(options[initialIndex]?.id ?? DEFAULT_TEAM_TIER_ID);
  const buttonRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const selected = options.find((option) => option.id === selectedId) ?? options[0];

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
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <p className="flex items-baseline gap-1 tabular-nums">
          <span className="text-[30px] leading-[1.1] font-bold tracking-[-0.03em] text-[#111111] sm:text-[44px]">
            {selected.price}
          </span>
          <span className={`text-[15.5px] font-medium ${MUTED}`}>{selected.perMonth}</span>
        </p>
        <p className={`text-[13.5px] leading-[1.5] tabular-nums ${MUTED}`}>{selected.creditsPerMonth}</p>
      </div>

      <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2">
        {options.map((option, index) => {
          const isSelected = option.id === selected.id;
          const isFullWidthLast = options.length % 2 === 1 && index === options.length - 1;
          return (
            <button
              key={option.id}
              ref={(node) => {
                buttonRefs.current[index] = node;
              }}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setSelectedId(option.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={`flex min-h-[56px] min-w-0 cursor-pointer rounded-lg border px-3 py-2.5 text-left transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1029D6] ${
                isFullWidthLast
                  ? "col-span-2 flex-row items-baseline justify-between gap-2"
                  : "flex-col justify-center gap-0.5"
              } ${
                isSelected
                  ? "border-[#1029D6] bg-[#1029D6]/[0.04] ring-1 ring-inset ring-[#1029D6]"
                  : "border-[#D6D6D6] bg-white hover:border-[#BDBDBD] hover:bg-[#F7F7F7]"
              }`}
            >
              <span className="inline-flex items-baseline gap-0.5 tabular-nums">
                <span className="text-[15.5px] leading-tight font-semibold text-[#111111]">{option.price}</span>
                <span className={`text-[13.5px] font-normal ${MUTED}`}>{option.perMonth}</span>
              </span>
              <span className={`text-[13.5px] leading-snug tabular-nums ${MUTED}`}>{option.creditsShort}</span>
            </button>
          );
        })}
      </div>

      <EntryLink
        placement="pricing"
        target="/billing"
        className={`h-11 w-full px-5 text-[15.5px] tabular-nums ${PRIMARY_BUTTON}`}
        start={selected.ctaStart}
        openConsole={selected.ctaSignedIn}
        arrow={false}
      />
    </div>
  );
}
