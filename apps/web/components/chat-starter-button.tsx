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
    }} className="group flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors outline-none hover:border-input-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-foreground">{card.title}</span>
        <span className="truncate text-2sm text-muted-foreground">{card.prompts[0] ?? card.tagline}</span>
      </span>
      <ArrowUpRight className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" strokeWidth={1.7} aria-hidden />
    </button>
  );
}
