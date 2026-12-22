"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { Search } from "lucide-react";
import type { Locale } from "@/lib/locale";
import { useEffect, useState } from "react";

export function HelpSearch({ groups, label, empty, locale }: {
  locale: Locale;
  groups: { title: string; articles: { title: string; summary: string; href: string }[] }[];
  label: string;
  empty: string;
}) {
  const [query, setQuery] = useState("");
  const term = query.toLowerCase().trim();
  const results = groups.map((group) => ({
    ...group,
    articles: group.articles.filter(({ title, summary }) =>
      [group.title, title, summary].some((text) => text.toLowerCase().includes(term))),
  })).filter((group) => group.articles.length);

  const count = results.reduce((total, group) => total + group.articles.length, 0);
  useEffect(() => {
    if (!term) return;
    const timeout = setTimeout(() => {
      trackProductEvent("waka_docs_search_finished", { surface: "help_center", locale, result_band: count === 0 ? "none" : count === 1 ? "one" : count <= 5 ? "few" : "many" });
    }, 350);
    return () => clearTimeout(timeout);
  }, [term, count, locale]);

  return (
    <section aria-label={label} className="mt-10 rounded-3xl bg-[#f6efdf] p-5 sm:p-10">
      <label className="flex items-center gap-3 rounded-xl border border-[#dcd6c9] bg-white px-5 py-4 focus-within:border-[#142cc6]">
        <Search aria-hidden size={20} />
        <input type="search" className="w-full" placeholder={label} aria-label={label} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="mt-6 grid items-start gap-3 md:grid-cols-2 lg:grid-cols-3">
        {results.map((group) => (
          <details key={group.title + Boolean(term)} open={Boolean(term)} className="rounded-xl border border-[#dcd6c9] bg-[#fffdf8] px-5">
            <summary className="cursor-pointer py-5 font-semibold">{group.title}</summary>
            {group.articles.map((article) => (
              <a key={article.href} className="block border-t border-[#dcd6c9] py-4 hover:text-[#142cc6]" onClick={() => trackProductEvent("waka_help_opened", { surface: "help_center", channel: "web" })} href={article.href}>
                <strong>{article.title} ↗</strong>
                <span className="mt-1 block text-sm text-[#605e57]">{article.summary}</span>
              </a>
            ))}
          </details>
        ))}
        {!results.length && <p role="status">{empty}</p>}
      </div>
    </section>
  );
}
