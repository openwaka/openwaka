import assert from "node:assert/strict";
import { test } from "node:test";

import { JOB_ID, isJobId } from "@waka/db";
import type { Job } from "@waka/protocol/api";
import { promptAnswers } from "@waka/protocol/web-chat";

import {
  CONVERSATION_ID, chatGroups, chatHref, chatRows, lastReplyAt, mainChatMark, newConversationId, openChat, showPane, waitingMark, type LiveChat,
} from "./conversations";

const [a, b, c] = ["a", "b", "c"].map((letter) => letter.repeat(24)) as [string, string, string];
const job = (id: string, over: Partial<Job> = {}): Job => ({
  id, title: id[0]!.toUpperCase(), service: null, state: "idle", at: "2026-12-20T08:00:00.000Z", from: null, task: null, conversation: true, cancels: 0,
  reply: null, news: null, problem: null, ...over,
});
const live = (entries: Record<string, Partial<LiveChat>>) => new Map(Object.entries(entries).map(([id, chat]) => [id, { running: false, held: false, ...chat }]));

test("a new conversation's ID is one the server takes", () => {
  assert.equal(CONVERSATION_ID, JOB_ID);
  const ids = Array.from({ length: 50 }, newConversationId);
  assert.ok(ids.every(isJobId));
  assert.equal(new Set(ids).size, ids.length);
});

test("an address names one conversation, and anything else is the main chat", () => {
  const read = (query: string) => openChat(new URLSearchParams(query));
  assert.deepEqual([read(""), read("job=nonsense"), read("prompt=Hi"), openChat(null)], Array(4).fill({ fresh: false }));
  assert.deepEqual(read(`job=${a}&run=1`), { id: a, fresh: false });
  assert.deepEqual([read("new"), read("new=nonsense"), read(`new=${a}`)], [{ fresh: true }, { fresh: true }, { id: a, fresh: true }]);
  for (const chat of [{ fresh: false }, { fresh: true }, { id: a, fresh: true }, { id: a, fresh: false }]) assert.deepEqual(read(chatHref(chat).split("?")[1] ?? ""), chat);
});

test("the list has the member's conversations and those about a teammate's task, but no task without one", () => {
  const list = { mine: [job(a), job(b, { conversation: false })], team: [job(c, { at: "2026-12-21T08:00:00.000Z" })] };
  assert.deepEqual(chatRows(list, new Map()).map(({ id }) => id), [c, a]);
  assert.deepEqual(chatRows(undefined, new Map()), []);
});

test("a row shows at once what this page started, and the server's word replaces it", () => {
  const sent = live({ [b]: { title: "New", at: "2026-12-22T08:00:00.000Z", running: true }, [c]: { held: true }, main: { running: true } });
  assert.deepEqual(chatRows({ mine: [job(a)], team: [] }, sent).map(({ id, title, mark }) => [id, title, mark]), [[b, "New", "working"], [a, "A", null]]);
  const listed = chatRows({ mine: [job(b, { title: "New report" }), job(a, { at: "2026-12-21T08:00:00.000Z" })], team: [] }, live({ [b]: { title: "New", at: "2026-12-22T08:00:00.000Z" } }));
  assert.deepEqual(listed.map(({ id, title, mark }) => [id, title, mark]), [[b, "New report", null], [a, "A", null]], "once, and still above what is older");
});

test("a row is marked only while something goes on or waits", () => {
  const states = ["working", "asks", "ready", "failed", "paused", "idle"] as const;
  const marks = (open?: string) => chatRows({ mine: states.map((state, index) => job(String(index).repeat(24), { state, at: `2026-12-2${9 - index}T08:00:00.000Z` })), team: [] }, new Map(), open).map(({ mark }) => mark);
  assert.deepEqual(marks(), ["working", "asks", "unread", null, null, null]);
  assert.deepEqual(marks("2".repeat(24)), ["working", "asks", null, null, null, null], "what is open is being read");
  assert.deepEqual([waitingMark([null, "working"]), waitingMark(["unread", "asks"]), waitingMark(["working", "unread"])], [null, "asks", "unread"]);
});

test("rows are grouped by the member's own days", () => {
  const rows = chatRows({ mine: ["2026-12-30T01:00:00Z", "2026-12-29T17:00:00Z", "2026-12-29T15:00:00Z", "2026-12-23T12:00:00Z", "2026-12-22T12:00:00Z"].map((at, index) => job(String(index).repeat(24), { at })), team: [] }, new Map());
  const groups = (timeZone: string) => chatGroups(rows, Date.parse("2026-12-30T02:00:00Z"), timeZone).map(({ name, rows }) => [name, rows.length]);
  assert.deepEqual(groups("UTC"), [["today", 1], ["yesterday", 2], ["week", 1], ["older", 1]]);
  assert.deepEqual(groups("Asia/Shanghai"), [["today", 2], ["yesterday", 1], ["week", 1], ["older", 1]]);
  assert.deepEqual(chatGroups([], 0, "UTC"), []);
});

test("conversations stay on the page in place, and idle ones leave it after a while", () => {
  let panes = { order: ["main"], recent: ["main"] };
  const open = (id: string, chats = live({})) => { panes = showPane(panes, id, chats); };
  open("one");
  open("main");
  assert.deepEqual(panes, { order: ["main", "one"], recent: ["main", "one"] }, "going back moves nothing");
  const busy = live({ main: { running: true }, one: { held: true } });
  for (const id of ["two", "three", "four", "five", "six", "seven"]) open(id, busy);
  assert.deepEqual(panes.order, ["main", "one", "two", "three", "four", "five", "six", "seven"]);
  open("eight", busy);
  assert.deepEqual(panes.order, ["main", "one", "three", "four", "five", "six", "seven", "eight"], "a running one and an unsent draft stay");
  open("nine");
  assert.deepEqual(panes.order, ["four", "five", "six", "seven", "eight", "nine"]);
});

test("the main chat says what happens in it while another conversation is open", () => {
  const message = (role: "user" | "assistant", text: string, at: string) => ({ id: role + at, role, parts: [{ type: "text" as const, text }], metadata: { at } });
  const said = [message("user", "Hi", "2026-12-20T08:00:00Z"), message("assistant", "Hello", "2026-12-20T08:00:05Z")];
  assert.equal(lastReplyAt({ messages: said }), "2026-12-20T08:00:05Z");
  assert.equal(lastReplyAt({ messages: [] }), "");
  assert.equal(mainChatMark({ messages: [] }, ""), null);
  assert.equal(mainChatMark({ messages: said }, "2026-12-20T08:00:05Z"), null);
  assert.equal(mainChatMark({ messages: said }, "2026-12-20T07:00:00Z"), "unread");
  assert.equal(mainChatMark({ messages: said, running: { messageId: "x" } }, ""), "working");
  const asks = [...said, message("assistant", `Which one?\n\n1. Yes\n2. No\n${promptAnswers("i1", ["yes", "no"])}`, "2026-12-20T09:00:00Z")];
  assert.equal(mainChatMark({ messages: asks }, "2026-12-21T08:00:00Z"), "asks", "also once it was read");
  assert.equal(mainChatMark({ messages: [...asks, message("user", "Yes", "2026-12-20T09:01:00Z")] }, "2026-12-21T08:00:00Z"), null);
});
