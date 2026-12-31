"use client";

import * as React from "react";
import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, ChevronDownIcon, Loader2, SearchIcon } from "lucide-react";
import { cn } from "cn";

import { useLocale } from "@/lib/i18n";
import {
  COMMON_TIME_ZONES,
  canonicalTimeZone,
  matchesTimeZone,
  pickerTimeZoneIds,
  timeZoneOptions,
  type TimeZoneOption,
} from "@/lib/time-zone";

type ZoneGroup = { key: "common" | "all" | "results"; items: TimeZoneOption[] };

/**
 * Searchable time zone picker styled like components/ui/select.tsx, with the same trigger height, popup and check
 * mark.
 * Without a search term, show COMMON_TIME_ZONES, the browser zone and the current value first, followed by all
 * zones in offset order.
 */
export function TimeZonePicker({
  value,
  browserZone,
  busy = false,
  disabled = false,
  onChange,
  className,
}: {
  /** Current IANA time zone name. */
  value: string;
  browserZone: string | null;
  busy?: boolean;
  disabled?: boolean;
  onChange: (zone: string) => void;
  className?: string;
}) {
  const { locale, t } = useLocale();
  const [query, setQuery] = React.useState("");
  const current = canonicalTimeZone(value);

  const options = React.useMemo(
    () => timeZoneOptions(locale, pickerTimeZoneIds([current, browserZone])),
    [locale, current, browserZone],
  );
  const byId = React.useMemo(() => new Map(options.map((option) => [option.id, option])), [options]);
  const selected = byId.get(current) ?? null;

  const groups = React.useMemo((): ZoneGroup[] => {
    if (query.trim()) {
      return [{ key: "results", items: options.filter((option) => matchesTimeZone(option, query)) }];
    }
    const pinned = new Set<string>([...COMMON_TIME_ZONES, current, ...(browserZone ? [canonicalTimeZone(browserZone)] : [])]);
    return [
      { key: "common", items: options.filter((option) => pinned.has(option.id)) },
      { key: "all", items: options },
    ];
  }, [options, query, current, browserZone]);

  const groupLabel = (key: ZoneGroup["key"]) =>
    key === "common" ? t("accountTimeZoneCommon") : key === "all" ? t("accountTimeZoneAll") : t("accountTimeZoneResults");

  return (
    <Combobox.Root<TimeZoneOption>
      items={groups}
      filter={null}
      value={selected}
      onValueChange={(next) => {
        if (next && next.id !== current) onChange(next.id);
      }}
      inputValue={query}
      onInputValueChange={(next) => setQuery(next)}
      onOpenChange={(open) => {
        if (open) setQuery("");
      }}
      itemToStringLabel={(option) => option.city}
      itemToStringValue={(option) => option.id}
      isItemEqualToValue={(a, b) => a.id === b.id}
      autoHighlight
      disabled={busy || disabled}
    >
      <Combobox.Trigger
        aria-label={t("accountTimeZone")}
        className={cn(
          "flex h-9 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-card py-2 pr-2.5 pl-3 text-left text-sm whitespace-nowrap transition-colors outline-none select-none hover:border-input-hover focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-popup-open:border-ring dark:bg-input/30 dark:hover:bg-input/50",
          className,
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          <span className="text-foreground">{selected?.city ?? value}</span>
          {selected?.name ? <span className="ml-2 text-muted-foreground">{selected.name}</span> : null}
        </span>
        {selected && selected.id !== "UTC" ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{selected.offset}</span> : null}
        {busy ? (
          <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <ChevronDownIcon className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
        )}
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner side="bottom" align="start" sideOffset={4} className="isolate z-50">
          <Combobox.Popup className="relative isolate z-50 flex max-h-[min(24rem,var(--available-height))] w-(--anchor-width) min-w-[min(20rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] origin-(--transform-origin) flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-overlay ring-1 ring-foreground/10 duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <div className="flex items-center gap-2 border-b border-border px-2.5">
              <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <Combobox.Input
                placeholder={t("accountTimeZoneSearch")}
                className="h-9 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"
              />
            </div>
            <Combobox.Empty className="px-3 py-6 text-center text-sm text-muted-foreground empty:hidden">
              {t("accountTimeZoneEmpty")}
            </Combobox.Empty>
            <Combobox.List className="min-h-0 flex-1 scroll-py-1 overflow-y-auto overscroll-contain p-1 empty:hidden">
              {(group: ZoneGroup) => (
                <Combobox.Group key={group.key} items={group.items} className="pb-1 last:pb-0">
                  <Combobox.GroupLabel className="sticky top-0 z-10 bg-popover px-1.5 py-1 text-xs text-muted-foreground">
                    {groupLabel(group.key)}
                  </Combobox.GroupLabel>
                  <Combobox.Collection>
                    {(option: TimeZoneOption) => (
                      <Combobox.Item
                        key={`${group.key}:${option.id}`}
                        value={option}
                        className="relative flex w-full cursor-default items-center gap-3 rounded-sm py-1.5 pr-8 pl-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-foreground">{option.city}</span>
                          {option.id === "UTC" ? null : <span className="block truncate text-xs text-muted-foreground">
                            {option.name || option.id}
                          </span>}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{option.offset}</span>
                        <Combobox.ItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                          <CheckIcon className="size-4" />
                        </Combobox.ItemIndicator>
                      </Combobox.Item>
                    )}
                  </Combobox.Collection>
                </Combobox.Group>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
