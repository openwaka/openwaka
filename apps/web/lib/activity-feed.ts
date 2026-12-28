import type { ActivityChange, ActivityFeed, ActivityItem, ActivityPage, ActivitySource } from "./activity";
import { ACTIVITY_SOURCES } from "./activity";
import { dayKey } from "./goal-days";

/** What the page holds: the waiting items, and the pages of history loaded so far. */
export type ActivityState = { feed?: ActivityFeed; pages?: ActivityPage[] };

/** The number in the menu: unread waiting activity items plus open incoming requests. */
export const unreadWaiting = (feed: ActivityFeed | undefined) => (feed?.waiting.filter((item) => item.unread).length ?? 0) + (feed?.openRequests ?? 0);

const time = (item: ActivityItem) => item.at ? Date.parse(item.at) : null;

/** Longest wait first. An item without a time goes last. */
export function byWait(items: readonly ActivityItem[]) {
  return items.toSorted((a, b) => (time(a) ?? Infinity) === (time(b) ?? Infinity) ? 0 : (time(a) ?? Infinity) - (time(b) ?? Infinity));
}

/**
 * The loaded history as one list. Pages can overlap when something was handled between two reads, and an item can be in both
 * answers for a moment. It is listed once, and what waits stays above.
 */
export function handledItems(pages: readonly ActivityPage[] | undefined, waiting: readonly ActivityItem[]) {
  const seen = new Set(waiting.map((item) => item.id));
  return (pages ?? []).flatMap((page) => page.items).filter((item) => !seen.has(item.id) && seen.add(item.id));
}

/** The items under the day they were handled in this time zone. One without a time stays with the item above it. */
export function byDay(items: readonly ActivityItem[], timeZone: string) {
  const days: { day: string; at: string | null; items: ActivityItem[] }[] = [];
  for (const item of items) {
    const last = days.at(-1), day = item.at ? dayKey(item.at, timeZone) : last?.day ?? "";
    if (last?.day === day) last.items.push(item);
    else days.push({ day, at: item.at, items: [item] });
  }
  return days;
}

/** Slack and Teams are offered while connected, everything else once the member had an item from it. The selected one always is. */
export function filterSources({ waiting, connected, sources }: ActivityFeed, selected: ActivitySource | null) {
  return ACTIVITY_SOURCES.filter((source) => source === selected || (source === "slack" || source === "teams"
    ? connected.includes(source) : sources.includes(source) || waiting.some((item) => item.source === source)));
}

const mapItems = ({ feed, pages }: ActivityState, change: (items: ActivityItem[]) => ActivityItem[]): ActivityState => ({
  feed: feed && { ...feed, waiting: change(feed.waiting) },
  pages: pages?.map((page) => ({ ...page, items: change(page.items) })),
});

/** Puts an item where its outcome and time belong, in place of what the lists hold under its id. */
export function placeItem(state: ActivityState, item: ActivityItem): ActivityState {
  const { feed, pages } = mapItems(state, (items) => items.filter((each) => each.id !== item.id));
  if (!item.outcome) return { feed: feed && { ...feed, waiting: [...feed.waiting, item] }, pages };
  if (!pages?.length) return { feed, pages };
  const isOlder = (each: ActivityItem) => (time(each) ?? 0) <= (time(item) ?? 0);
  const found = pages.findIndex((page) => page.items.some(isOlder)), index = found < 0 ? pages.length - 1 : found;
  return { feed, pages: pages.map((page, each) => {
    if (each !== index) return page;
    const at = page.items.findIndex(isOlder);
    return { ...page, items: page.items.toSpliced(at < 0 ? page.items.length : at, 0, item) };
  }) };
}

/** The lists as they are after the change. */
export function applyChange(state: ActivityState, item: ActivityItem, change: Exclude<ActivityChange, "undo">, now: string): ActivityState {
  if (change === "seen") return mapItems(state, (items) => items.map((each) => each.id === item.id ? { ...each, unread: false } : each));
  if (change === "remove") return mapItems(state, (items) => items.filter((each) => each.id !== item.id));
  return placeItem(state, { ...item, outcome: "dismissed", unread: false, at: now });
}

/** Shows a change at once and takes it back when the server refuses it. Returns the error code. */
export async function tryChange(update: (next: (state: ActivityState) => ActivityState) => void, next: (state: ActivityState) => ActivityState,
  back: (state: ActivityState) => ActivityState, send: () => Promise<string | null>) {
  update(next);
  const error = await send();
  // Again after success: a refresh that ran meanwhile may have read the lists from before the change.
  update(error ? back : next);
  return error;
}
