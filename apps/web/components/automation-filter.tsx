"use client";

import * as React from "react";
import { Popover } from "@base-ui/react/popover";
import { ArrowDown, ArrowUp, ListFilter, X } from "lucide-react";
import { cn } from "cn";

import type { SortState } from "@/components/data-table";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLocale } from "@/lib/i18n";

export type FilterChoice = {
  id: string;
  label: string;
  value: string;
  /** The value that filters nothing. */
  none: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
};

function FilterSelect({ choice, children }: { choice: FilterChoice; children?: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-2sm font-medium text-foreground">{choice.label}</p>
      <div className="flex gap-2">
        <Select value={choice.value} onValueChange={(value) => { if (value) choice.onChange(value); }}>
          <SelectTrigger className="min-w-0 flex-1" aria-label={choice.label}>
            <SelectValue>{(value) => choice.options.find((option) => option.value === value)?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {choice.options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {children}
      </div>
    </div>
  );
}

/** What narrows or orders a list and is set now and then: behind one button that counts what is set. */
export function FilterMenu({ choices, sort, onSortDirection, className }: {
  choices: FilterChoice[];
  sort: SortState;
  onSortDirection: () => void;
  className?: string;
}) {
  const { t } = useLocale();
  const count = choices.filter((choice) => choice.value !== choice.none).length;
  const direction = t(sort?.direction === "desc" ? "remindersSortDescending" : "remindersSortAscending");
  return (
    <Popover.Root>
      <Popover.Trigger aria-label={count ? t("automationsFilterCount", { count }) : undefined} className={cn(buttonVariants({ variant: "outline" }), "data-popup-open:bg-accent", className)}>
        <ListFilter strokeWidth={1.7} aria-hidden />
        <span className="max-sm:sr-only">{t("automationsFilter")}</span>
        {count ? <span aria-hidden className="text-2sm font-normal text-muted-foreground tabular-nums">{count}</span> : null}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={6} collisionPadding={12} className="isolate z-50">
          <Popover.Popup aria-label={t("automationsFilter")} className="w-72 max-w-(--available-width) space-y-4 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-overlay outline-none">
            {choices.map((choice) => (
              <FilterSelect key={choice.id} choice={choice}>
                {choice.id === "sort" && sort ? (
                  <Button type="button" variant="outline" size="icon" aria-label={direction} title={direction} onClick={onSortDirection}>
                    {sort.direction === "asc" ? <ArrowUp /> : <ArrowDown />}
                  </Button>
                ) : null}
              </FilterSelect>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The choices that are set, each with its own way out, and one for all. An empty list offers that one itself. */
export function FilterChips({ choices, onClear }: { choices: FilterChoice[]; onClear?: () => void }) {
  const { t } = useLocale();
  const set = choices.filter((choice) => choice.value !== choice.none);
  if (!set.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {set.map((choice) => {
        const name = choice.options.find((option) => option.value === choice.value)?.label ?? "";
        const text = choice.id === "sort" ? `${choice.label}: ${name}` : name;
        return (
          <button key={choice.id} type="button" aria-label={t("automationsFilterRemove", { name: text })} onClick={() => choice.onChange(choice.none)}
            className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-muted pr-2 pl-3 text-2sm text-foreground transition-colors hover:bg-count focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid pointer-coarse:h-10">
            <span className="truncate">{text}</span>
            <X aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        );
      })}
      {onClear ? <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-10" onClick={onClear}>{t("remindersClearFiltersBtn")}</Button> : null}
    </div>
  );
}
