"use client";

import * as React from "react";

/**
 * Underlined tabs with counts over a three-column grid: "all" plus one tab per group, each showing only its group's
 * items. Every item is in the HTML and shows without JavaScript; the tabs only hide the others. A tab's `note` is one
 * line shown under the tabs while that tab is selected.
 */
export function FilterTabsGrid({
  label,
  allLabel,
  tabs,
  items,
}: {
  /** The tabs' accessible name. */
  label: string;
  allLabel: string;
  tabs: readonly { id: string; label: string; note?: string }[];
  /** Server-rendered cards, each tagged with the tab it belongs to. */
  items: readonly { key: string; tab: string; node: React.ReactNode }[];
}) {
  const [active, setActive] = React.useState<string | null>(null);
  const note = tabs.find((tab) => tab.id === active)?.note;
  const options = [{ id: null, label: allLabel, count: items.length }, ...tabs.map((tab) => ({ id: tab.id, label: tab.label, count: items.filter((item) => item.tab === tab.id).length }))];

  return (
    <div className="flex flex-col gap-10 sm:gap-12">
      <div className="flex flex-col gap-5">
        {/* The baseline is an inset shadow, so the selected tab's underline sits on it while the row scrolls sideways on a phone. */}
        <div role="group" aria-label={label} className="flex gap-x-8 overflow-x-auto text-[15px] shadow-[inset_0_-1px_0_#E5E5E5] [scrollbar-width:none]">
          {options.map((option) => {
            const selected = option.id === active;
            return (
              <button
                key={option.id ?? "all"}
                type="button"
                aria-pressed={selected}
                onClick={() => setActive(option.id)}
                className={`shrink-0 border-b-2 pb-3.5 whitespace-nowrap transition-colors ${selected ? "border-[#111111] font-medium text-[#111111]" : "border-transparent text-[#5E5E5E] hover:text-[#111111]"}`}
              >
                {option.label}
                <span className="ml-1.5 font-normal text-[#68645b] tabular-nums">{option.count}</span>
              </button>
            );
          })}
        </div>
        {note ? <p className="text-[15px] text-[#5E5E5E]">{note}</p> : null}
      </div>
      <ul className="grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <li key={item.key} hidden={active !== null && item.tab !== active}>
            {item.node}
          </li>
        ))}
      </ul>
    </div>
  );
}
