import { useSearchParams } from "next/navigation";

/** The page tab in the address (`?tab=`), null for the first tab, which has no parameter. Switching adds a history entry. */
export function useTabParam(first: string) {
  const requested = useSearchParams().get("tab");
  function changeTab(next: string) {
    const url = new URL(window.location.href);
    if (next === first) url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.pushState(null, "", url);
  }
  return [requested, changeTab] as const;
}
