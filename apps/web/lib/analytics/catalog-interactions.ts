"use client";

import { useEffect, useRef } from "react";
import { searchCategories } from "./catalog/connections";
import { trackProductEvent } from "./product-client";

type Catalog = "connectors" | "custom_mcp" | "custom_api" | "skills" | "plugins";
export function openCatalogItem(catalog: Catalog, index: number, entry: "search" | "browse" | "connected" | "skill_detail" | "plugin_preview" | "skill_draft", orgId?: string | null) {
  trackProductEvent("waka_catalog_item_opened", {
    org_id: orgId, catalog, entry_point: entry, rank_band: index === 0 ? "first" : index < 5 ? "two_to_five" : "later",
  });
}

export function useCatalogSearch(catalog: "connectors" | "custom" | "skills", orgId: string | null | undefined, query: string, category: string | null, count: number | null) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    const filter = query && category ? "query_category" : query ? "query" : category ? "category" : null;
    if (!filter || count === null) {
      last.current = null;
      return;
    }
    // Compare the query in memory only. Background refreshes must not count the same search twice.
    const signature = JSON.stringify([catalog, orgId, query, category]);
    if (last.current === signature) return;
    const timer = window.setTimeout(() => {
      last.current = signature;
      trackProductEvent("waka_catalog_search_finished", {
        org_id: orgId, catalog, filter_kind: filter,
        ...(category && { category: searchCategories.find(value => value === category) ?? "other" }),
        result_band: count === 0 ? "zero" : count === 1 ? "one" : count <= 10 ? "two_to_ten" : "more_than_ten",
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [catalog, orgId, query, category, count]);
}
