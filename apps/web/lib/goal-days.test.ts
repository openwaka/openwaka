import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { goalDays, gutter, headline, sinceVisit, soon, waited } from "./goal-days";
import { endGoalDraft, goalDraft, isGoalConversation, lastVisit, newGoalConversation, saveVisit, startOver } from "./goal-draft";

const zone = "Asia/Shanghai";
const now = Date.parse("2026-12-24T10:42:00+08:00");
const entry = (at: string, text: string) => ({ at, text });
const said = (at: string | undefined, message: string) => ({ at, message });

test("messages and progress share the days of the member's own time zone", () => {
  const log = [entry("2026-12-20T15:59:00Z", "Three booked"), entry("2026-12-20T16:01:00Z", "Four booked")];
  const messages = [said("2026-12-20T16:00:30Z", "a"), said("2026-12-24T01:00:00Z", "b")];
  const read = (timeZone: string) => goalDays(messages, log, now, timeZone).map((day) => [day.key, day.moments.map((moment) => moment.message ?? moment.entry)]);
  assert.deepEqual(read(zone), [["2026-12-20", ["Three booked"]], ["2026-12-21", ["a", "Four booked"]], ["2026-12-24", ["b"]]]);
  assert.deepEqual(read("UTC"), [["2026-12-20", ["Three booked", "a", "Four booked"]], ["2026-12-24", ["b"]]]);
});

test("messages keep their order, and one without a time is being written now", () => {
  const messages = [said("2026-12-23T01:00:00Z", "first"), said("2026-12-22T01:00:00Z", "second"), said(undefined, "third")];
  assert.deepEqual(goalDays(messages, [], now, zone).map((day) => [day.key, day.moments.map((moment) => moment.message)]), [["2026-12-23", ["first", "second"]], ["2026-12-24", ["third"]]]);
});

test("the gutter names the month once", () => {
  const days = goalDays([], ["2026-11-30", "2026-12-01", "2026-12-14"].map((day) => entry(day + "T04:00:00Z", day)), now, zone);
  assert.deepEqual(gutter(days, zone, "zh"), ["11月30日", "12月1日", "14日"]);
  assert.deepEqual(gutter(days, zone, "en"), ["Nov 30", "Dec 1", "14"]);
  assert.deepEqual(gutter(days, zone, "de"), ["30. Nov.", "1. Dez.", "14."]);
  assert.deepEqual(gutter(days.slice(1), zone, "zh", Date.parse("2026-12-01T00:00:00Z")), ["1日", "14日"], "under a day of the same month");
});

test("coming back tells what was written down since, only after more than a day and only when there is something", () => {
  const log = [entry("2026-12-19T02:00:00Z", "Two booked"), entry("2026-12-21T02:00:00Z", "Four booked"), entry("2026-12-23T02:00:00Z", "Five booked")];
  const since = (visit: string | null) => sinceVisit(log, visit, now, zone);
  assert.deepEqual(since("2026-12-20T18:00:00+08:00"), { days: 4, at: Date.parse("2026-12-20T18:00:00+08:00"), news: log.slice(1), before: "Two booked" });
  assert.equal(since("2026-12-18T18:00:00+08:00")?.before, null);
  assert.equal(since("2026-12-23T11:00:00+08:00"), null, "less than a day ago");
  assert.equal(since("2026-12-23T10:30:00+08:00"), null, "nothing since, a day ago");
  for (const visit of [null, "", "yesterday"]) assert.equal(since(visit), null);
});

test("a question leads with its question, a report with its first sentence", () => {
  assert.deepEqual(headline("林骁只有周六有空，要约吗？他能给的时间是 1月9日 14:00。", "zh"), { lead: "林骁只有周六有空，要约吗？", rest: "他能给的时间是 1月9日 14:00。", long: false });
  assert.deepEqual(headline("He can only do Saturday. Shall I book it?", "en"), { lead: "He can only do Saturday. Shall I book it?", rest: "", long: false });
  const reason = "He answered this morning that he travels for the whole of January and that only one Saturday is left.";
  assert.deepEqual(headline(`${reason} Shall I book it? Tell me today.`, "en"), { lead: "Shall I book it?", rest: `${reason} Tell me today.`, long: false });
  assert.deepEqual(headline("Six booked, four to go. Five have not **replied**.\nNext check tomorrow.", "en"), { lead: "Six booked, four to go", rest: "Five have not **replied**.\nNext check tomorrow.", long: false });
  assert.deepEqual(headline("**Ten** calls booked", "en"), { lead: "Ten calls booked", rest: "", long: false });
  assert.equal(headline("a ".repeat(60) + "b", "en").long, true);
  assert.deepEqual(headline("", "en"), { lead: "", rest: "", long: false });
});

test("a link in the line that leads can still be opened under it", () => {
  const list = "The [list of cafés](https://app.example/docs/abc_def) is ready.";
  assert.deepEqual(headline(list, "en"), { lead: "The list of cafés is ready", rest: list, long: false });
  assert.deepEqual(headline(`${list} Two are new.\nNext check tomorrow.`, "en"), { lead: "The list of cafés is ready", rest: `${list} Two are new.\nNext check tomorrow.`, long: false });
  assert.equal(headline("Is [this draft](https://app.example/docs/abc) OK to send?", "en").rest, "Is [this draft](https://app.example/docs/abc) OK to send?");
  const bare = "The list is ready: https://app.example/docs/abc_def?x=1";
  assert.equal(headline(bare, "en").rest, bare, "an address is not cut at its question mark");
  assert.equal(headline("Six booked. See [the list](https://app.example/docs/abc).", "en").rest, "See [the list](https://app.example/docs/abc).", "a link further down stands there once");
});

test("the next check and a wait read as people say them", () => {
  assert.equal(soon("2026-12-24T16:00:00+08:00", now, zone, "zh"), "今天 16:00");
  assert.equal(soon("2026-12-25T09:00:00+08:00", now, zone, "en"), "tomorrow 09:00");
  assert.equal(soon("2026-12-28T09:00:00+08:00", now, zone, "de"), "28. Dez. 09:00");
  const ago = (minutes: number, locale: "en" | "zh" = "en") => waited(new Date(now - minutes * 60_000).toISOString(), now, locale);
  assert.deepEqual([ago(0), ago(59), ago(130), ago(60 * 24 * 3)], ["1 minute", "59 minutes", "2 hours", "3 days"]);
  assert.equal(ago(130, "zh"), "2 小时");
});

const browser = globalThis as { window?: unknown };
let saved: Map<string, string>;
beforeEach(() => {
  saved = new Map();
  browser.window = { localStorage: {
    getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key),
  } };
});
afterEach(() => { delete browser.window; });

test("a new goal keeps its conversation until it starts or someone starts over", () => {
  const id = goalDraft("team");
  assert.match(id, /^goal-[A-Za-z0-9_-]{32}$/);
  assert.equal(goalDraft("team"), id, "coming back goes on with the same talk");
  assert.notEqual(goalDraft("other"), id, "each team has its own");
  const next = startOver("team");
  assert.notEqual(next, id);
  assert.equal(goalDraft("team"), next);
  endGoalDraft("team", id);
  assert.equal(goalDraft("team"), next, "a goal that started in another tab leaves this talk alone");
  endGoalDraft("team", next);
  assert.notEqual(goalDraft("team"), next);
  assert.equal(new Set(Array.from({ length: 50 }, newGoalConversation)).size, 50);
  assert.deepEqual([id, null, "chat", "goal-1", `web:m1:${id}`, id + "?x"].map(isGoalConversation), [true, false, false, false, false, false], "a link names no other chat");
});

test("the last visit is kept for each goal, and a browser without storage still works", () => {
  assert.equal(lastVisit("g1"), null);
  saveVisit("g1", new Date(now));
  assert.deepEqual([lastVisit("g1"), lastVisit("g2")], [new Date(now).toISOString(), null]);
  Object.defineProperty(browser.window, "localStorage", { get() { throw new Error("denied"); } });
  assert.equal(lastVisit("g1"), null);
  saveVisit("g1");
  assert.match(goalDraft("team"), /^goal-/);
});
