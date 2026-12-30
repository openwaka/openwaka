import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { between, dateLabel, headline, soon, timeAgo, waited } from "./goal-days";
import { endGoalDraft, goalDraft, isGoalConversation, newGoalConversation, startOver } from "./goal-draft";

const zone = "Asia/Shanghai";
const now = Date.parse("2026-12-24T10:42:00+08:00");
const line = (at: string, text: string) => ({ at: Date.parse(at), text });
/** What stands above each message and after the last, with a date as its day of the month. */
const read = (messages: string[], lines: ReturnType<typeof line>[], timeZone = zone) => between(messages.map((at) => Date.parse(at)), lines, now, timeZone)
  .map((slot) => slot.map(({ at, line }) => line?.text ?? new Date(at).toLocaleDateString("en", { timeZone, day: "numeric" })));

test("what was written down stands at its time between the messages, and a date above the first of each day in the member's own time zone", () => {
  const lines = [line("2026-12-20T16:01:00Z", "Four booked"), line("2026-12-20T15:59:00Z", "Three booked"), line("2026-12-24T02:00:00Z", "Five booked")];
  const messages = ["2026-12-20T16:00:30Z", "2026-12-24T01:00:00Z"];
  assert.deepEqual(read(messages, lines), [["20", "Three booked", "21"], ["Four booked", "24"], ["Five booked"]]);
  assert.deepEqual(read(messages, lines, "UTC"), [["20", "Three booked"], ["Four booked", "24"], ["Five booked"]]);
  assert.deepEqual(read([], lines.slice(2)), [["Five booked"]], "a goal without messages here");
  assert.deepEqual(read(messages.slice(0, 1), [line(messages[0]!, "Done")]), [["21"], ["Done"]], "at the time of a message it follows it");
});

test("a conversation of today shows no date, one of another day does", () => {
  const lines = [line("2026-12-24T01:30:00Z", "Three booked")];
  assert.deepEqual(read(["2026-12-24T01:00:00Z", "2026-12-24T02:00:00Z"], lines), [[], ["Three booked"], []]);
  assert.deepEqual(read(["2026-12-23T01:00:00Z", "2026-12-23T02:00:00Z"], []), [["23"], [], []]);
  assert.deepEqual(read([], []), [[]]);
});

test("messages keep their order, also when one has an earlier time than the one before it", () => {
  assert.deepEqual(read(["2026-12-23T01:00:00Z", "2026-12-22T01:00:00Z", "2026-12-24T01:00:00Z"], [line("2026-12-22T02:00:00Z", "Two booked")]),
    [["22", "Two booked", "23"], [], ["24"], []]);
});

test("a question is told by its question, a report by its first sentence", () => {
  assert.equal(headline("林骁只有周六有空，要约吗？他能给的时间是 1月9日 14:00。", "zh"), "林骁只有周六有空，要约吗？");
  assert.equal(headline("He can only do Saturday. Shall I book it?", "en"), "He can only do Saturday. Shall I book it?");
  const reason = "He answered this morning that he travels for the whole of January and that only one Saturday is left.";
  assert.equal(headline(`${reason} Shall I book it? Tell me today.`, "en"), "Shall I book it?");
  assert.equal(headline("Six booked, four to go. Five have not **replied**.\nNext check tomorrow.", "en"), "Six booked, four to go");
  assert.equal(headline("**Ten** calls booked", "en"), "Ten calls booked");
  assert.equal(headline("The [list of cafés](https://app.example/docs/abc_def) is ready. Two are new.", "en"), "The list of cafés is ready");
  assert.equal(headline("", "en"), "");
});

test("the next check and a wait read as people say them", () => {
  assert.equal(soon("2026-12-24T16:00:00+08:00", now, zone, "zh"), "今天 16:00");
  assert.equal(soon("2026-12-25T09:00:00+08:00", now, zone, "en"), "tomorrow 09:00");
  assert.equal(soon("2026-12-28T09:00:00+08:00", now, zone, "de"), "28. Dez. 09:00");
  const ago = (minutes: number, locale: "en" | "zh" = "en") => waited(new Date(now - minutes * 60_000).toISOString(), now, locale);
  assert.deepEqual([ago(0), ago(59), ago(130), ago(60 * 24 * 3)], ["1 minute", "59 minutes", "2 hours", "3 days"]);
  assert.equal(ago(130, "zh"), "2 小时");
  const past = (minutes: number, locale: "en" | "zh" | "de" | "pt-BR") => timeAgo(new Date(now - minutes * 60_000).toISOString(), now, locale);
  assert.deepEqual([past(0, "en"), past(60 * 24, "en"), past(130, "zh"), past(59, "de"), past(60 * 48, "pt-BR")],
    ["1 minute ago", "1 day ago", "2 小时前", "vor 59 Minuten", "há 2 dias"]);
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

test("a browser without storage still starts a new goal", () => {
  Object.defineProperty(browser.window, "localStorage", { get() { throw new Error("denied"); } });
  assert.match(goalDraft("team"), /^goal-/);
});

test("a Chinese date has spaces around its numbers", () => {
  assert.equal(dateLabel("2026-12-28T10:00:00Z", "UTC", "zh"), "12 月 28 日");
  assert.equal(dateLabel("2026-12-28T10:00:00Z", "UTC", "en"), "Dec 28");
});
