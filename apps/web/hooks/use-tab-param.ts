import { useSearchParams } from "next/navigation";

/** The page tab or filter in the address (`?tab=`), null for the first one, which has no parameter. Switching adds a history entry. */
export function useTabParam(first: string, name = "tab") {
  const requested = useSearchParams().get(name);
  function changeTab(next: string) {
    const url = new URL(window.location.href);
    if (next === first) url.searchParams.delete(name);
    else url.searchParams.set(name, next);
    window.history.pushState(null, "", url);
  }
  return [requested, changeTab] as const;
}
