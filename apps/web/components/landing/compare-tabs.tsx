"use client";

import * as React from "react";
import { ArrowRight, Check } from "lucide-react";
import { WakaMark } from "@/components/waka-mark";
import type { LandingCopy } from "@/components/landing/copy";

/**
 * "Same task. Different result.": one task at a time, a personal AI tool on the left and Waka on the right. Every task
 * is in the HTML; the buttons only choose which one shows. Product names are text only (DESIGN.md brand rules).
 */
export function CompareTabs({ copy }: { copy: LandingCopy["compare"] }) {
  const [tab, setTab] = React.useState(0);
  return (
    <div className="flex flex-col gap-9">
      <div role="group" aria-label={copy.pick} className="flex flex-wrap gap-2">
        {copy.items.map((item, index) => (
          <button
            key={item.label}
            type="button"
            aria-pressed={index === tab}
            onClick={() => setTab(index)}
            className={`h-11 rounded-md border px-[18px] text-[15px] transition-colors ${index === tab ? "border-[#111111] bg-[#111111] font-semibold text-white" : "border-[#D6D6D6] bg-white hover:border-[#111111]"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="grid">
        {copy.items.map((item, index) => (
          <div
            key={item.label}
            aria-hidden={index === tab ? undefined : true}
            className={`col-start-1 row-start-1 flex flex-col items-stretch gap-4 md:flex-row ${index === tab ? "" : "invisible"}`}
          >
            <div className="flex flex-1 flex-col gap-4 rounded-xl border border-[#E5E5E5] bg-[#FBFBFB] p-6 sm:p-7">
              <span className="text-sm font-semibold text-[#68645b]">{copy.who}</span>
              <ol className="flex flex-col gap-3">
                {item.left.map((line) => (
                  <li key={line} className="flex gap-2.5 text-[15.5px] leading-[1.6] text-[#5E5E5E]">
                    <span aria-hidden className="mt-2.5 size-1.5 shrink-0 rounded-full bg-[#BDBDBD]" />
                    {line}
                  </li>
                ))}
              </ol>
              <span className="mt-auto text-sm text-[#68645b]">{copy.result}{item.leftResult}</span>
            </div>
            <span aria-hidden className="flex size-11 shrink-0 items-center justify-center self-center rounded-md border border-[#E5E5E5] bg-white">
              <ArrowRight className="size-5 rotate-90 md:rotate-0" strokeWidth={1.8} />
            </span>
            <div className="flex flex-1 flex-col gap-4 rounded-xl border-2 border-[#1029D6] p-6 sm:p-7">
              <span className="flex items-center gap-2 text-sm font-semibold text-[#1029D6]">
                <WakaMark cut="extrabold" aria-hidden className="size-5" />
                Setall
              </span>
              <ol className="flex flex-col gap-3">
                {item.right.map((line) => (
                  <li key={line} className="flex gap-2.5 text-[15.5px] leading-[1.6]">
                    <Check aria-hidden className="mt-[3px] size-[18px] shrink-0 text-[#1029D6]" strokeWidth={2.2} />
                    {line}
                  </li>
                ))}
              </ol>
              <span className="mt-auto text-sm font-semibold">{copy.result}{item.rightResult}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
