"use client";

import * as React from "react";
import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";

import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale } from "@/lib/i18n";
import { composerTiers, modelDisplayName, type ComposerTier, type ModelSettings } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";

/** What a model costs next to the others, from its place in the catalog. A model outside it has no mark. */
const PRICE = { fast: "$", balanced: "$$", deep: "$$$" } as const;

/**
 * Picks the model of the next message: the usual one, or the team's deep model. Renders nothing when there is no choice
 * to make (`composerTiers`). `finalFocus` gets the focus after a choice, so the person can go on writing.
 */
export function ComposerModelPicker({ settings, value, onChange, finalFocus, className }: {
  settings: ModelSettings | null;
  value: ComposerTier;
  onChange: (tier: ComposerTier) => void;
  finalFocus?: React.RefObject<HTMLElement | null>;
  className?: string;
}) {
  const { t } = useLocale();
  const picked = React.useRef(false);
  const hint = React.useId();
  const models = composerTiers(settings);
  if (!settings || !models) return null;
  const names = { balanced: t("modelBalanced"), smart: t("modelSmart") };
  const about = { balanced: t("modelBalancedHint"), smart: t("modelSmartHint") };
  return (
    <DropdownMenu onOpenChange={open => { if (open) picked.current = false; }}>
      <DropdownMenuTrigger
        aria-label={`${t("modelCommands")}: ${names[value]}`}
        data-tier={value}
        className={cn(
          "flex h-9 shrink-0 items-center gap-1 rounded-full px-3 text-2sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          value === "smart"
            ? "bg-primary/10 text-primary hover:bg-primary/15 dark:bg-primary/20 dark:text-[var(--code-keyword)]"
            : "text-muted-foreground hover:bg-muted hover:text-foreground data-popup-open:bg-muted",
          className,
        )}
      >
        {names[value]}
        <ChevronDown aria-hidden className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" sideOffset={8} aria-describedby={hint} className="w-72 max-w-(--available-width)"
        finalFocus={() => (picked.current && finalFocus?.current) || true}>
        <DropdownMenuRadioGroup value={value} onValueChange={(tier: ComposerTier) => onChange(tier)}>
          {(["balanced", "smart"] as const).map(tier => {
            const price = settings.catalog.find(model => model.id === models[tier])?.tier;
            return (
              <DropdownMenuRadioItem key={tier} value={tier} label={names[tier]} onClick={() => { picked.current = true; }} className="px-3 py-2">
                <span className="flex items-center justify-between gap-2 font-medium">
                  {names[tier]}
                  <Menu.RadioItemIndicator><Check aria-hidden className="size-4 text-primary" /></Menu.RadioItemIndicator>
                </span>
                <span className="block text-2sm text-muted-foreground">{about[tier]}</span>
                <span className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate">{modelDisplayName(models[tier])}</span>
                  {price ? <span>{PRICE[price]}</span> : null}
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
        <p id={hint} className="px-3 pt-1 pb-2 text-xs text-muted-foreground">{t("modelNextOnly")}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
