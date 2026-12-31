"use client";

import { useMemo, useRef } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Check, X } from "lucide-react";
import { COUNTRY_CODES } from "@/lib/countries";
import { earlyAccessCopy } from "@/lib/early-access-copy";
import { MAX_TARGET_MARKETS } from "@/lib/early-access-form";
import { localeTag, type Locale } from "@/lib/locale";

const NAME = "targetMarkets";
/** Common short forms that `Intl` does not know. */
const ALIASES: Record<string, string> = { US: "USA", AE: "UAE" };

/** Names differ between ICU versions, so the server must not render them: the form shows this only on its second step. */
function marketOptions(locale: Locale, global: string) {
  const tag = localeTag(locale);
  const long = new Intl.DisplayNames(tag, { type: "region" });
  const short = new Intl.DisplayNames(tag, { type: "region", style: "short" });
  const option = (code: string, name: string, ...others: string[]) =>
    // A search matches from the start of any word. Chinese has no spaces, so there it matches from any character.
    ({ code, name, keys: [...others, ...Array.from(name.matchAll(/\p{Script=Han}|[\p{L}\p{M}]+/gu), word => name.slice(word.index))] });
  const countries = COUNTRY_CODES.map(code => option(code, long.of(code)!, code, short.of(code)!, ALIASES[code] ?? code));
  return [option("global", global), ...countries.sort((a, b) => a.name.localeCompare(b.name, tag))];
}
type Option = ReturnType<typeof marketOptions>[number];

export function TargetMarketsField({ locale, value, onChange }: { locale: Locale; value: string[]; onChange: (value: string[]) => void }) {
  const c = earlyAccessCopy[locale];
  const field = useRef<HTMLDivElement>(null);
  const { startsWith } = Combobox.useFilter({ locale: localeTag(locale) });
  const { items, names } = useMemo(() => {
    const options = marketOptions(locale, c.globalMarket);
    return {
      items: Combobox.createItems(options, { getValue: option => option.code, getLabel: option => option.name }),
      names: new Map(options.map(option => [option.code, option.name])),
    };
  }, [locale, c]);
  const full = value.length >= MAX_TARGET_MARKETS;
  return <div className="ea-field ea-markets" ref={field}>
    <label htmlFor={NAME} id={`${NAME}-label`}>{c.targetMarkets} <span className="ea-hint">{c.optional}</span></label>
    <Combobox.Root multiple items={items} value={value} autoHighlight filter={(option: Option, query) => option.keys.some(key => startsWith(key, query))}
      onValueChange={(next, { reason }) => {
        // Escape closes the list. A second press must not remove every choice.
        if (reason === "escape-key") return;
        onChange(next.at(-1) === "global" ? ["global"] : next.filter(code => code !== "global"));
      }}>
      <Combobox.Chips className="ea-market-chips" aria-labelledby={`${NAME}-label`}>
        {value.map(code => <Combobox.Chip key={code} className="ea-market">{names.get(code) ?? code}
          <Combobox.ChipRemove tabIndex={0} aria-label={c.removeMarket.replace("{name}", names.get(code) ?? code)}><X aria-hidden /></Combobox.ChipRemove></Combobox.Chip>)}
        <Combobox.Input id={NAME} placeholder={c.addMarket} autoComplete="off"
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); /* It chooses, and never sends the form. */ }} />
      </Combobox.Chips>
      <Combobox.Portal container={field}>
        <Combobox.Positioner className="ea-market-positioner" sideOffset={8}>
          <Combobox.Popup className="ea-market-popup">
            <Combobox.Empty>{c.noMarket}</Combobox.Empty>
            <Combobox.List aria-labelledby={`${NAME}-label`}>{(option: Option) =>
              <Combobox.Item key={option.code} value={option.code} disabled={full && option.code !== "global" && !value.includes(option.code)}>
                {option.name}<Combobox.ItemIndicator><Check aria-hidden /></Combobox.ItemIndicator></Combobox.Item>}</Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
    <p role="status" className="ea-hint">{full && c.marketLimit.replace("{count}", String(MAX_TARGET_MARKETS))}</p>
  </div>;
}
