import type { LandingCopy } from "@/components/landing/copy";

type Card = LandingCopy["collab"]["card"];

/** The team knowledge card: facts the team settled on, each marked saved. On the homepage's "why" cards and `/product`. */
export function TeamMemoryCard({ memory }: { memory: LandingCopy["why"]["memory"] }) {
  return (
    <span className="flex-1 rounded-xl border border-[#E5E5E5] bg-white text-[13px]">
      <span className="block border-b border-[#EDEDED] px-3 py-[9px] font-semibold">{memory.title}</span>
      {memory.items.map((item, index) => (
        <span key={item} className={`flex justify-between gap-2 px-3 py-[9px] ${index < memory.items.length - 1 ? "border-b border-[#EDEDED]" : ""}`}>
          {item}
          <span className="shrink-0 text-[#127A3A]">{memory.saved}</span>
        </span>
      ))}
    </span>
  );
}

const TONES = {
  pending: "bg-[#EEF1FD] text-[#1029D6]",
  warning: "bg-[#FDF0E6] text-[#8A4B12]",
} as const;

/** A still confirmation card for the collaboration and safety samples: title, one detail line, the approver and the two buttons. */
export function StillCard({ card, ask }: { card: Card; ask: string }) {
  return (
    <span className="flex w-[360px] max-w-full flex-col overflow-hidden rounded-[12px] border border-[#E5E5E5] bg-white">
      <span className={`block px-3.5 py-2.5 font-semibold ${TONES[card.tone]}`}>{card.title}</span>
      <span className="flex flex-col gap-1 px-3.5 py-3 leading-[1.5]">
        <span>{card.line}</span>
        <span className="text-[13px] text-[#5E5E5E]">
          {ask} <span className="text-[#1029D6]">@{card.approver}</span>
        </span>
        <span className="mt-2 flex flex-wrap items-center gap-2">
          <span className="inline-flex h-8 items-center rounded-[8px] bg-[#1029D6] px-4 text-white">{card.confirm}</span>
          <span className="inline-flex h-8 items-center rounded-[8px] border border-[#D6D6D6] px-4">{card.cancel}</span>
          {card.waiting ? <span className="text-xs text-[#68645b]">{card.waiting}</span> : null}
        </span>
      </span>
    </span>
  );
}
