"use client";

import { useEffect, useRef } from "react";
import { ArrowUpRight } from "lucide-react";
import { starterCodes } from "@/lib/analytics/catalog/access";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { SkillShowcaseCard } from "@/lib/skill-showcase";

export function ChatStarterButton({ card, slot, orgId, impressionKey, seen, onSelect }: {
  card: SkillShowcaseCard; slot: number; orgId: string | null; impressionKey: string; seen: Set<string>; onSelect(): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const code = (card.source === "managed" && starterCodes.find(name => name === card.name)) || "other";
  const { category, source } = card;
  useEffect(() => {
    if (seen.has(impressionKey) || !button.current || typeof IntersectionObserver === "undefined") return;
    let timer: number | undefined;
    let inView = false;
    function update() {
      window.clearTimeout(timer);
      if (!inView || document.visibilityState !== "visible" || seen.has(impressionKey)) return;
      timer = window.setTimeout(() => {
        if (document.visibilityState !== "visible" || seen.has(impressionKey)) return;
        seen.add(impressionKey);
        trackProductEvent("waka_starter_impression", { surface: "chat", org_id: orgId, slot, template_code: code, category, source_kind: source });
      }, 1000);
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        inView = entry.isIntersecting && entry.intersectionRatio >= 0.5;
        update();
      }
    }, { threshold: 0.5 });
    observer.observe(button.current);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [impressionKey, seen, orgId, slot, code, category, source]);

  return (
    <button ref={button} type="button" onClick={() => {
      onSelect();
      trackProductEvent("waka_starter_selected", { surface: "chat", org_id: orgId, slot, template_code: code, category, source_kind: source });
    }} className="group flex flex-col gap-1 rounded-xl border border-border bg-card px-3.5 py-2.5 text-left transition-colors hover:border-foreground/35">
      <span className="flex w-full items-center justify-between gap-2 text-[13px] font-medium text-foreground">
        <span className="truncate">{card.title}</span>
        <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" aria-hidden />
      </span>
      <span className="line-clamp-1 text-xs text-muted-foreground">{card.prompts[0] ?? card.tagline}</span>
    </button>
  );
}
