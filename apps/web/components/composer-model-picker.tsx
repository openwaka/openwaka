"use client";

import * as React from "react";
import { Popover } from "@base-ui/react/popover";
import { Slider } from "@base-ui/react/slider";
import { ChevronDown } from "lucide-react";

import { useLocale } from "@/lib/i18n";
import { composerTiers, modelDisplayName, type ComposerTier, type ModelSettings } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";

/** The stops of the slider, from left to right. */
const TIERS = ["balanced", "smart"] as const satisfies readonly ComposerTier[];

/** What a model costs next to the others, from its place in the catalog. A model outside it has no mark. */
const PRICE = { fast: 1, balanced: 2, deep: 3 } as const;

/**
 * Picks the model of the next message with a slider of two stops: the usual model, or the team's deep one. Renders
 * nothing when there is no choice to make (`composerTiers`). `onChange` follows the slider while it is dragged,
 * `onCommit` comes once per change, when it is let go. `steersCurrentReply` says that a message sent now joins the
 * running reply, which keeps its model.
 */
export function ComposerModelPicker({ settings, value, onChange, onCommit, steersCurrentReply, className }: {
  settings: ModelSettings | null;
  value: ComposerTier;
  onChange: (tier: ComposerTier) => void;
  onCommit?: (tier: ComposerTier) => void;
  steersCurrentReply?: boolean;
  className?: string;
}) {
  const { t } = useLocale();
  const trigger = React.useRef<HTMLButtonElement>(null);
  const models = composerTiers(settings);
  if (!settings || !models) return null;
  const names = { balanced: t("modelBalanced"), smart: t("modelSmart") };
  const model = modelDisplayName(models[value]);
  const tier = settings.catalog.find(({ id }) => id === models[value])?.tier;
  const stop = TIERS.indexOf(value);
  /** Lifts the popover above the whole message box, so it leaves the Queue switch it points to free. */
  const aboveMessageBox = () => {
    const box = trigger.current?.closest("form");
    return box ? trigger.current!.getBoundingClientRect().top - box.getBoundingClientRect().top + 8 : 8;
  };
  return (
    <Popover.Root>
      <Popover.Trigger
        ref={trigger}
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
      </Popover.Trigger>
      <Popover.Portal>
        {/* The two names differ in width. Without anchor tracking the popover stays under the pointer while the pill changes size. */}
        <Popover.Positioner disableAnchorTracking side="top" align="end" sideOffset={steersCurrentReply ? aboveMessageBox : 8} collisionPadding={8} className="isolate z-50 outline-none">
          <Popover.Popup aria-label={t("modelCommands")}
            className="w-56 max-w-(--available-width) origin-(--transform-origin) rounded-xl border bg-popover p-3 text-popover-foreground shadow-overlay outline-none duration-100 motion-safe:data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 motion-safe:data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <p className="flex items-center justify-between gap-3 text-xs font-medium">
              <span className="truncate text-foreground">{model}</span>
              {tier ? (
                <span aria-hidden data-price={PRICE[tier]} className="shrink-0 tracking-wide text-foreground">
                  {"$".repeat(PRICE[tier])}<span className="text-muted-foreground/35">{"$".repeat(3 - PRICE[tier])}</span>
                </span>
              ) : null}
            </p>
            <Slider.Root className="mt-2" min={0} max={TIERS.length - 1} value={stop}
              onValueChange={next => onChange(TIERS[next]!)} onValueCommitted={next => onCommit?.(TIERS[next]!)}>
              {/* The thumb's middle travels between the paddings, half a thumb each. The rail and its fill reach over them, so a resting thumb ends flush with the rail. */}
              <Slider.Control data-slot="model-slider" className="flex h-6 w-full cursor-pointer touch-none items-center px-2 select-none">
                <Slider.Track className="relative h-1.5 w-full before:absolute before:-inset-x-2 before:inset-y-0 before:rounded-full before:bg-muted">
                  <Slider.Indicator className="h-full rounded-full bg-primary transition-[width] duration-150 ease-out motion-reduce:transition-none"
                    style={{ insetInlineStart: "-0.5rem", width: `calc(${(stop / (TIERS.length - 1)) * 100}% + 0.5rem)` }} />
                  <Slider.Thumb data-slot="model-slider-thumb" aria-label={t("modelCommands")} getAriaValueText={() => `${names[value]}, ${model}`}
                    className="size-4 cursor-grab rounded-full bg-white shadow-sm ring-1 ring-black/15 transition-[left,inset-inline-start,scale] duration-150 ease-out hover:scale-105 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring data-dragging:scale-105 data-dragging:cursor-grabbing dark:ring-white/25 motion-reduce:transition-none" />
                </Slider.Track>
              </Slider.Control>
            </Slider.Root>
            <div className="mt-1.5 flex items-center justify-between">
              {TIERS.map(name => (
                <button key={name} type="button" aria-pressed={name === value}
                  className="-mx-1 rounded px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:font-medium aria-pressed:text-foreground"
                  onClick={() => {
                    if (name === value) return;
                    onChange(name);
                    onCommit?.(name);
                  }}>{names[name]}</button>
              ))}
            </div>
            {steersCurrentReply ? (
              <Popover.Description className="mt-2 border-t border-border/60 pt-2 text-xs leading-snug text-muted-foreground">{t("modelSteersReply")}</Popover.Description>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
