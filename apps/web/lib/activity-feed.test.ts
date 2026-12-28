import assert from "node:assert/strict";
import { test } from "node:test";

import type { ActivityFeed, ActivityItem, ReceivedDocRequest } from "./activity";
import { applyChange, byDay, byWait, filterSources, handledItems, mergeHandledByDay, mergeWaiting, placeItem, tryChange, unreadWaiting, visibleHandledRequests, type ActivityState } from "./activity-feed";

const item = (id: string, over: Partial<ActivityItem> = {}): ActivityItem => ({
  id, kind: "approval", source: "slack", title: id, at: "2026-12-24T09:00:00.000Z", unread: true, url: "https://x.slack.com/1", href: null,
  room: "sales", direct: false, question: null, run: null, outcome: null, ...over,
});
const handled = (id: string, hour: string, over: Partial<ActivityItem> = {}) => item(id, { outcome: "approved", unread: false, at: `2026-12-24T${hour}:00:00.000Z`, ...over });
const feed = (waiting: ActivityItem[], over: Partial<ActivityFeed> = {}): ActivityFeed => ({ waiting, connected: ["slack"], sources: ["slack"], ...over });
const ids = (items: readonly ActivityItem[] | undefined) => items?.map((each) => each.id);

/** The lists of the page, and a server that answers with `error`. */
function page(state: ActivityState, error: string | null = null) {
  const seen: ActivityState[] = [];
  return { seen, now: () => state, update: (next: (state: ActivityState) => ActivityState) => { state = next(state); seen.push(state); }, send: async () => error };
}

test("the longest wait is first and an item without a time is last", () => {
  const list = [item("none", { at: null }), item("late", { at: "2026-12-24T11:00:00.000Z" }), item("early", { at: "2026-12-23T11:00:00.000Z" }), item("none too", { at: null })];
  assert.deepEqual(ids(byWait(list)), ["early", "late", "none", "none too"]);
});

test("the menu counts only what waits and was not opened", () => {
  assert.equal(unreadWaiting(feed([item("a"), item("b", { unread: false }), item("c")])), 2);
  assert.equal(unreadWaiting(feed([item("a"), item("b", { unread: false })], { openRequests: 3 })), 4);
  assert.equal(unreadWaiting(feed([], { openRequests: 2 })), 2);
  assert.equal(unreadWaiting(undefined), 0);
});

test("pages that overlap list an item once, and what waits is not listed as handled", () => {
  const pages = [{ items: [handled("a", "12"), handled("b", "11")], next: "1" }, { items: [handled("b", "11"), handled("c", "10"), handled("w", "09")], next: null }];
  assert.deepEqual(ids(handledItems(pages, [item("w")])), ["a", "b", "c"]);
  assert.deepEqual(handledItems(undefined, []), []);
});

test("days follow the member's time zone", () => {
  const list = [handled("a", "18"), handled("b", "15"), handled("c", "10", { at: null })];
  assert.deepEqual(byDay(list, "UTC").map(({ day, items }) => [day, ids(items)]), [["2026-12-24", ["a", "b", "c"]]]);
  assert.deepEqual(byDay(list, "Asia/Shanghai").map(({ day, items }) => [day, ids(items)]), [["2026-12-25", ["a"]], ["2026-12-24", ["b", "c"]]]);
});

test("Slack and Teams are filters while connected, other sources once there was an item", () => {
  const data = feed([item("a", { source: "web" })], { connected: ["slack"], sources: ["teams", "task"] });
  assert.deepEqual(filterSources(data, null), ["slack", "web", "task"]);
  assert.deepEqual(filterSources(data, "teams"), ["slack", "teams", "web", "task"], "a link to a filter shows which one is on");
});

test("a dismissed item moves to the top of the history, and undo puts it back unread", async () => {
  const waits = item("w"), at = "2026-12-24T13:00:00.000Z";
  const lists = page({ feed: feed([waits, item("x")]), pages: [{ items: [handled("a", "12")], next: null }] });
  const forward = (state: ActivityState) => applyChange(state, waits, "dismiss", at), back = (state: ActivityState) => placeItem(state, waits);
  assert.equal(await tryChange(lists.update, forward, back, lists.send), null);
  assert.deepEqual([ids(lists.now().feed!.waiting), ids(lists.now().pages![0].items)], [["x"], ["w", "a"]]);
  assert.deepEqual([lists.now().pages![0].items[0].outcome, unreadWaiting(lists.now().feed)], ["dismissed", 1]);
  await tryChange(lists.update, back, forward, lists.send);
  assert.deepEqual([ids(lists.now().feed!.waiting)!.sort(), ids(lists.now().pages![0].items), unreadWaiting(lists.now().feed)], [["w", "x"], ["a"], 2]);
});

test("a refused change shows at once and is taken back, without losing another change made meanwhile", async () => {
  const waits = item("w"), other = item("x"), at = "2026-12-24T13:00:00.000Z";
  const lists = page({ feed: feed([waits, other]), pages: [{ items: [handled("a", "12")], next: null }] }, "NETWORK_ERROR");
  const error = await tryChange(lists.update, (state) => applyChange(state, waits, "dismiss", at), (state) => placeItem(state, waits), async () => {
    assert.deepEqual(ids(lists.now().feed!.waiting), ["x"]);
    lists.update((state) => applyChange(state, other, "seen", at));
    return "NETWORK_ERROR";
  });
  assert.equal(error, "NETWORK_ERROR");
  assert.deepEqual(byWait(lists.now().feed!.waiting).map(({ id, unread }) => [id, unread]).sort(), [["w", true], ["x", false]]);
  assert.deepEqual(ids(lists.now().pages![0].items), ["a"]);
});

test("a refused undo leaves the item dismissed", async () => {
  const waits = item("w"), at = "2026-12-24T13:00:00.000Z";
  const forward = (state: ActivityState) => applyChange(state, waits, "dismiss", at);
  const lists = page(forward({ feed: feed([waits]), pages: [{ items: [], next: null }] }), "not_found");
  assert.equal(await tryChange(lists.update, (state) => placeItem(state, waits), forward, lists.send), "not_found");
  assert.deepEqual([ids(lists.now().feed!.waiting), ids(lists.now().pages![0].items)], [[], ["w"]]);
});

test("undo puts a removed item back at its time, also on a later page", () => {
  const all = [["a", "15"], ["b", "14"], ["c", "13"], ["d", "12"], ["e", "11"]].map(([id, hour]) => handled(id, hour));
  const state: ActivityState = { feed: feed([]), pages: [{ items: all.slice(0, 2), next: "1" }, { items: all.slice(2), next: null }] };
  for (const each of all) {
    const removed = applyChange(state, each, "remove", "");
    assert.equal(ids(handledItems(removed.pages, []))!.includes(each.id), false);
    assert.deepEqual(ids(handledItems(placeItem(removed, each).pages, [])), ["a", "b", "c", "d", "e"], each.id);
  }
});

test("a refresh that read the old lists while the change was sent does not bring the item back", async () => {
  const waits = item("w"), old = { feed: feed([waits]), pages: [{ items: [], next: null }] };
  const lists = page(old);
  await tryChange(lists.update, (state) => applyChange(state, waits, "dismiss", "2026-12-24T13:00:00.000Z"), (state) => placeItem(state, waits), async () => {
    lists.update(() => old);
    return null;
  });
  assert.deepEqual([ids(lists.now().feed!.waiting), ids(lists.now().pages![0].items)], [[], ["w"]]);
});

test("opening an item only takes its dot away", () => {
  const state = applyChange({ feed: feed([item("w")]), pages: [{ items: [handled("a", "12", { unread: true })], next: null }] }, item("w"), "seen", "");
  assert.deepEqual([state.feed!.waiting[0].unread, state.feed!.waiting[0].outcome, state.pages![0].items[0].unread], [false, null, true]);
});

const docReq = (docId: string, at: string, state: ReceivedDocRequest["state"] = "allowed"): ReceivedDocRequest => ({
  docId, memberId: "m-1", title: docId, name: "Mia", email: "mia@example.test", state, at,
});

test("waiting items and open doc requests merge longest-wait first", () => {
  const merged = mergeWaiting(
    [item("late-approval", { at: "2026-12-24T11:00:00.000Z" }), item("no-time", { at: null })],
    [docReq("early-doc", "2026-12-24T08:00:00.000Z", "open"), docReq("mid-doc", "2026-12-24T10:00:00.000Z", "open")],
  );
  assert.deepEqual(
    merged.map((entry) => entry.kind === "item" ? entry.item.id : entry.request.docId),
    ["early-doc", "mid-doc", "late-approval", "no-time"],
  );
});

test("handled doc requests respect paginated history bounds until history reaches its end", () => {
  const historyPage1 = [handled("h1", "15"), handled("h2", "12")];
  const reqs = [
    docReq("recent-doc", "2026-12-24T14:00:00.000Z", "allowed"),
    docReq("boundary-doc", "2026-12-24T12:00:00.000Z", "declined"),
    docReq("older-doc", "2026-12-23T10:00:00.000Z", "ended"),
  ];
  // While more history pages exist, older doc requests wait until history reaches their date.
  assert.deepEqual(
    visibleHandledRequests(reqs, historyPage1, "more").map((r) => r.docId),
    ["recent-doc", "boundary-doc"],
  );
  assert.deepEqual(visibleHandledRequests(reqs, [], "loading"), [], "waits while first history page is loading");

  // Once the next page loads past the older doc request, it joins the list in chronological order.
  const historyPage2 = [...historyPage1, item("h3", { outcome: "approved", at: "2026-12-22T09:00:00.000Z" })];
  assert.deepEqual(
    visibleHandledRequests(reqs, historyPage2, "more").map((r) => r.docId),
    ["recent-doc", "boundary-doc", "older-doc"],
  );

  // When history has no more pages (even if older than the last history item), every handled request is shown.
  assert.deepEqual(
    visibleHandledRequests(reqs, historyPage1, "end").map((r) => r.docId),
    ["recent-doc", "boundary-doc", "older-doc"],
  );

  const grouped = mergeHandledByDay(historyPage1, visibleHandledRequests(reqs, historyPage1, "end"), "UTC");
  assert.deepEqual(
    grouped.map(({ day, entries }) => [day, entries.map((e) => e.kind === "item" ? e.item.id : e.request.docId)]),
    [
      ["2026-12-24", ["h1", "recent-doc", "h2", "boundary-doc"]],
      ["2026-12-23", ["older-doc"]],
    ],
  );
});
