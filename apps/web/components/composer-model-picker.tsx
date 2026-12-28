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

/** From an end of the track to the middle of a thumb resting there: half of its 48px and a gap of 4px. */
const THUMB_INSET = "1.75rem";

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
        <Popover.Positioner side="top" align="start" sideOffset={steersCurrentReply ? aboveMessageBox : 8} collisionPadding={8} className="isolate z-50 outline-none">
          <Popover.Popup aria-label={t("modelCommands")}
            className="w-80 max-w-(--available-width) origin-(--transform-origin) rounded-2xl border bg-popover p-4 text-popover-foreground shadow-overlay outline-none duration-100 motion-safe:data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 motion-safe:data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <p className="text-sm font-medium">{t(value === "smart" ? "modelSmartHint" : "modelBalancedHint")}</p>
            <p className="mt-0.5 flex items-center justify-between gap-3 text-2sm text-muted-foreground">
              <span className="truncate">{model}</span>
              {tier ? (
                <span aria-hidden data-price={PRICE[tier]} className="font-medium tracking-wide text-foreground">
                  {"$".repeat(PRICE[tier])}<span className="text-muted-foreground/40">{"$".repeat(3 - PRICE[tier])}</span>
                </span>
              ) : null}
            </p>
            <Slider.Root className="mt-4" min={0} max={TIERS.length - 1} value={stop}
              onValueChange={next => onChange(TIERS[next]!)} onValueCommitted={next => onCommit?.(TIERS[next]!)}>
              <Slider.Control data-slot="model-slider" style={{ paddingInline: THUMB_INSET }}
                className="flex h-10 w-full cursor-pointer touch-none rounded-full bg-muted select-none has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring">
                <Slider.Track className="relative h-full w-full">
                  <Slider.Indicator className="rounded-full bg-primary transition-[width] duration-200 ease-out motion-reduce:transition-none"
                    style={{ insetInlineStart: `-${THUMB_INSET}`, width: `calc(${(stop / (TIERS.length - 1)) * 100}% + 2 * ${THUMB_INSET})` }} />
                  <span aria-hidden className="absolute top-1/2 left-0 size-1.5 -translate-1/2 rounded-full bg-primary-foreground/60" />
                  <span aria-hidden className="absolute top-1/2 left-full size-1.5 -translate-1/2 rounded-full bg-muted-foreground/50" />
                  <Slider.Thumb data-slot="model-slider-thumb" aria-label={t("modelCommands")} getAriaValueText={() => `${names[value]}, ${model}`}
                    className="h-8 w-12 cursor-grab rounded-full bg-white shadow-sm transition-[left,inset-inline-start] duration-200 ease-out data-dragging:cursor-grabbing motion-reduce:transition-none" />
                </Slider.Track>
              </Slider.Control>
            </Slider.Root>
            <div className="mt-1 flex justify-between">
              {TIERS.map(name => (
                <button key={name} type="button" aria-pressed={name === value}
                  className="h-9 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:font-semibold aria-pressed:text-foreground"
                  onClick={() => {
                    if (name === value) return;
                    onChange(name);
                    onCommit?.(name);
                  }}>{names[name]}</button>
              ))}
            </div>
            <Popover.Description className="mt-2 text-xs text-muted-foreground">{t(steersCurrentReply ? "modelSteersReply" : "modelNextOnly")}</Popover.Description>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
