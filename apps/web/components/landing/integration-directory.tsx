"use client";

import Image from "next/image";
import { Search } from "lucide-react";
import { useState } from "react";
import type { LandingCopy } from "@/components/landing/copy";
import { EntryLink } from "@/components/landing/entry-link";

/** Category order matches the localized labels shown under the homepage connector wall. */
const groups = [
  ["Shopify", "WooCommerce", "BigCommerce", "AfterShip", "Adobe Commerce", "17TRACK", "BaseLinker", "ASIN Data API", "PayPal", "Stripe"],
  ["Klaviyo", "YouTube", "LinkedIn", "Google Search Console"],
  ["Gmail", "ClickUp", "Trello"],
  ["Salesforce", "Intercom", "Attio"],
  ["Google Analytics", "PostHog", "Amplitude", "Mixpanel"],
  ["GitHub", "Figma", "Linear", "Datadog"],
];

export function IntegrationDirectory({ copy, services, all }: {
  copy: LandingCopy["integrations"];
  services: readonly (readonly [string, string])[];
  all: string;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(-1);
  const visible = services.filter(([name]) =>
    (category === -1 || groups[category].includes(name)) && name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <>
      <label className="flex items-center gap-3 rounded-xl border border-[#dcd6c9] bg-white px-5 py-4 focus-within:border-[#142cc6]">
        <Search size={20} aria-hidden />
        <input type="search" aria-label={copy.search} placeholder={copy.search}
          value={query} onChange={(event) => setQuery(event.target.value)} className="w-full" />
      </label>
      <div className="my-7 flex flex-wrap gap-2" role="group" aria-label={copy.title}>
        {[all, ...copy.categories].map((label, i) => (
          <button type="button" key={label} aria-pressed={category === i - 1} onClick={() => setCategory(i - 1)}
            className="cursor-pointer rounded-full border border-[#dcd6c9] px-4 py-2 text-sm font-medium hover:border-[#142cc6] aria-pressed:bg-[#171911] aria-pressed:text-white">
            {label}
          </button>
        ))}
      </div>
      <p role="status" className={visible.length ? "sr-only" : ""}>{visible.length ? `${copy.search} · ${visible.length}` : copy.empty}</p>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map(([name, file]) => (
          <li key={name}>
            <EntryLink preserveContent placement="hero" target={`/chat?prompt=${encodeURIComponent(copy.prompt.replace("{service}", name))}`}
              className="group flex items-center gap-4 rounded-xl border border-[#dcd6c9] bg-[#fffdf8] p-5 transition-colors hover:border-[#142cc6]">
              <Image src={`/brands/integrations/${file}`} unoptimized alt="" width={32} height={32} />
              <span><strong className="block">{name}</strong><span className="text-sm text-[#605e57]">{copy.ask}</span></span>
              <span aria-hidden className="ml-auto text-[#142cc6]">↗</span>
            </EntryLink>
          </li>
        ))}
      </ul>
    </>
  );
}
