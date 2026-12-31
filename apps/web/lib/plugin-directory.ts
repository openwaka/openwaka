import type { CatalogListItem } from "@/components/connector-view";
import { listedPlugins, type ListedPlugin } from "./plugin-list";

type Installation = { id: string; name: string; displayName?: string; listed?: string };
type Entry<T> = CatalogListItem | ListedPlugin | T;

/** Only a stored list ID proves a match. A manually installed namesake still needs its own warning. */
export function pluginDirectory<T extends Installation>(
  services: CatalogListItem[], installed: T[], visible: T[], recommendations: ListedPlugin[],
  category: string | null, alphabetical: boolean,
) {
  const linked = new Set(installed.map(item => item.listed));
  const found = new Set(recommendations.map(item => item.id));
  const packages = installed.filter(item => visible.includes(item) || (item.listed && found.has(item.listed)));
  const suggested = recommendations.filter(item => !linked.has(item.id));
  const categoryOf = (entry: Entry<T>, id: string) => {
    if ("service" in entry) return entry.categoryIds.includes(id);
    if ("category" in entry) return entry.category === id;
    return !!entry.listed && listedPlugins.some(item => item.id === entry.listed && item.category === id);
  };
  const matches = (entry: Entry<T>) => !category || categoryOf(entry, category);
  const name = (entry: Entry<T>) => "service" in entry ? entry.displayName
    : "category" in entry ? entry.name : entry.displayName?.trim() || entry.name;
  const order = (items: Entry<T>[]) => alphabetical
    ? items.sort((a, b) => Number("builtIn" in b && b.builtIn) - Number("builtIn" in a && a.builtIn) ||
      name(a).localeCompare(name(b))) : items;
  const added: Entry<T>[] = [...packages];
  const available: CatalogListItem[] = [];
  for (const app of services) {
    const { active, reconnecting, expired } = app.accounts;
    if (app.builtIn) added.unshift(app);
    else if (app.custom || active + reconnecting + expired) added.push(app);
    else available.push(app);
  }
  // Keep both lists discoverable on narrow screens without changing their relative popularity order.
  const more: Entry<T>[] = [...available];
  suggested.forEach((item, index) => more.splice(2 * index + 1, 0, item));
  const all = [...added, ...more];
  return {
    total: all.length,
    addedCount: added.length,
    count: (id: string) => all.filter(entry => categoryOf(entry, id)).length,
    added: order(added.filter(matches)),
    more: order(more.filter(matches)),
  };
}
