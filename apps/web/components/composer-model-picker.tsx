"use client";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useLocale } from "@/lib/i18n";
import { composerTiers, modelDisplayName, type ComposerTier, type ModelSettings } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";

/** What a model costs next to the others, from its place in the catalog. A model outside it has no mark. */
const PRICE = { fast: "$", balanced: "$$", deep: "$$$" } as const;

/**
 * Picks the model of the next message with one click: the usual model, or the team's deep one. Renders nothing when
 * there is no choice to make (`composerTiers`). `onChange` comes only when the choice changes. `steersCurrentReply`
 * says that a message sent now joins the running reply, which keeps its model.
 */
export function ComposerModelPicker({ settings, value, onChange, steersCurrentReply, className }: {
  settings: ModelSettings | null;
  value: ComposerTier;
  onChange: (tier: ComposerTier) => void;
  steersCurrentReply?: boolean;
  className?: string;
}) {
  const { t } = useLocale();
  const models = composerTiers(settings);
  if (!settings || !models) return null;
  return (
    <TooltipProvider delay={250}>
      <div role="group" aria-label={t("modelCommands")} data-tier={value}
        className={cn("inline-flex h-9 shrink-0 items-center rounded-full bg-muted p-1", className)}>
        {(["balanced", "smart"] as const).map(name => {
          const tier = settings.catalog.find(({ id }) => id === models[name])?.tier;
          return (
            // The tooltip covers the message above, so it goes away as soon as the pointer leaves the button.
            <Tooltip key={name} disableHoverablePopup>
              <TooltipTrigger type="button" aria-pressed={name === value} closeOnClick={false}
                onClick={() => { if (name !== value) onChange(name); }}
                className={cn(
                  "h-7 rounded-full px-3 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  name !== value ? "text-muted-foreground hover:text-foreground"
                    : name === "smart" ? "bg-card text-primary shadow-sm dark:bg-input dark:text-[var(--code-keyword)]" : "bg-card text-foreground shadow-sm dark:bg-input",
                )}>
                {t(name === "smart" ? "modelSmart" : "modelBalanced")}
              </TooltipTrigger>
              <TooltipContent role="tooltip" className="flex-col items-start gap-0.5">
                <span>{modelDisplayName(models[name])}{tier ? <span className="opacity-70"> · {PRICE[tier]}</span> : null}</span>
                {name === "smart" && steersCurrentReply ? <span className="opacity-70">{t("modelSteersReply")}</span> : null}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
}
