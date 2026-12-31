import assert from "node:assert/strict";
import { test } from "node:test";

import { JOB_ID, isJobId } from "@waka/db";
import type { Job, JobList } from "@waka/protocol/api";
import { promptAnswers } from "@waka/protocol/web-chat";

import {
  CONVERSATION_ID, chatGroups, chatHref, conversationsIn, fitsName, foundChats, lastReplyAt, mainChatMark, newConversationId, openChat, placeJob, showPane,
  splitMatch, waitingMark, type Kept, type LiveChat,
} from "./conversations";

const [a, b, c] = ["a", "b", "c"].map((letter) => letter.repeat(24)) as [string, string, string];
const job = (id: string, over: Partial<Job> = {}): Job => ({
  id, title: id[0]!.toUpperCase(), service: null, state: "idle", at: "2026-12-20T08:00:00.000Z", from: null, task: null, conversation: true, cancels: 0,
  reply: null, news: null, problem: null, pinnedAt: null, archivedAt: null, ...over,
});
const live = (entries: Record<string, Partial<LiveChat>>) => new Map(Object.entries(entries).map(([id, chat]) => [id, { running: false, held: false, ...chat }]));

const day = (date: number) => `2026-12-${date}T08:00:00.000Z`;
const groups = (list: JobList | undefined, chats: ReadonlyMap<string, LiveChat> = new Map(), { archived, kept = [], open }: { archived?: Job[]; kept?: Kept[]; open?: string } = {}) =>
  chatGroups(conversationsIn(list, archived && { mine: archived, team: [] }), chats, kept, open);
const names = ({ pinned, recent, archived }: ReturnType<typeof groups>) => [pinned, recent, archived].map((rows) => rows.map(({ title }) => title).join());

test("a new conversation's ID is one the server takes", () => {
  assert.equal(CONVERSATION_ID, JOB_ID);
  const ids = Array.from({ length: 50 }, newConversationId);
  assert.ok(ids.every(isJobId));
  assert.equal(new Set(ids).size, ids.length);
  // `/jobs/search` is a route of its own, next to `/jobs/{jobId}`.
  assert.equal(isJobId("search"), false);
});

test("an address names one conversation, and anything else is the main chat", () => {
  const read = (query: string) => openChat(new URLSearchParams(query));
  assert.deepEqual([read(""), read("job=nonsense"), read("prompt=Hi"), openChat(null)], Array(4).fill({ fresh: false }));
  assert.deepEqual(read(`job=${a}&run=1`), { id: a, fresh: false });
  assert.deepEqual([read("new"), read("new=nonsense"), read(`new=${a}`)], [{ fresh: true }, { fresh: true }, { id: a, fresh: true }]);
  for (const chat of [{ fresh: false }, { fresh: true }, { id: a, fresh: true }, { id: a, fresh: false }]) assert.deepEqual(read(chatHref(chat).split("?")[1] ?? ""), chat);
});

test("the list has the member's conversations and those about a teammate's task, but no task without one", () => {
  const list = { mine: [job(a), job(b, { conversation: undefined })], team: [job(c, { at: "2026-12-21T08:00:00.000Z" })] };
  assert.deepEqual(groups(list).recent.map(({ id }) => id), [c, a]);
  assert.deepEqual(names(groups(undefined)), ["", "", ""]);
});

test("the last pinned one is on top, and what is archived stands apart, also when it is pinned", () => {
  const list = { mine: [job(a, { at: day(23), pinnedAt: day(20) }), job(b, { at: day(22) })], team: [job(c, { pinnedAt: day(21) })] };
  const archived = [job("d".repeat(24), { pinnedAt: day(24), archivedAt: day(25) }), job("e".repeat(24), { at: day(24), archivedAt: day(24) })];
  assert.deepEqual(names(groups(list, new Map(), { archived })), ["C,A", "B", "E,D"]);
  assert.deepEqual(names(groups(list, new Map(), { archived: [job(b, { archivedAt: day(22) })] })), ["C,A", "B", ""], "back in the list, and not read again among the archived ones");
});

test("a change shows until the server has answered, whatever the lists say meanwhile, and goes when it was refused", () => {
  const list = { mine: [job(a, { at: day(23) }), job(b)], team: [] }, kept = (id: string, change: Kept["change"], at = day(26)): Kept => ({ id, change, at });
  assert.deepEqual(names(groups(list, new Map(), { kept: [kept(b, { pinned: true }), kept(a, { archived: true })] })), ["B", "", "A"]);
  assert.deepEqual(names(groups(list, new Map(), { kept: [kept(a, { title: "First" }), kept(a, { title: "Second", pinned: true }), kept(a, { pinned: false })] })), ["", "Second,B", ""], "one after the other");
  assert.deepEqual(names(groups({ mine: [], team: [] }, new Map(), { archived: [job(a, { archivedAt: day(24) })], kept: [kept(a, { archived: false })] })), ["", "A", ""]);
  assert.deepEqual(names(groups(undefined, live({ [c]: { title: "New", at: day(22) } }), { kept: [kept(c, { pinned: true })] })), ["New", "", ""], "also one that the server's list does not have yet");
  assert.deepEqual(names(groups(list)), ["", "A,B", ""]);
});

test("the server's answer puts a conversation into one of its two lists", () => {
  const list = { mine: [job(a), job(b)], team: [job(c)] }, away = { mine: [job("d".repeat(24), { archivedAt: day(20) })], team: [] };
  const both = (changed: Job | null, id = changed!.id) => [placeJob(list, id, changed, false)!, placeJob(away, id, changed, true)!].map(({ mine, team }) => [...mine, ...team].map(({ title }) => title).join());
  assert.deepEqual(both(job(c, { title: "Renamed" })), ["A,B,Renamed", "D"]);
  assert.deepEqual(both(job(b, { archivedAt: day(26) })), ["A,C", "B,D"]);
  assert.deepEqual(both(job("d".repeat(24))), ["D,A,B,C", ""]);
  assert.deepEqual(both(null, a), ["B,C", "D"]);
  assert.equal(placeJob(undefined, a, job(a), false), undefined, "a list that was never read stays unknown");
});

test("a search shows titles at once and adds what the server found in the messages", () => {
  const { recent: rows } = groups({ mine: [job(a, { title: "Blanket prices", at: day(23) }), job(b, { title: "Visa rules" })], team: [] });
  const found = (words: string, answer: Parameters<typeof foundChats>[1] = null, gone: string[] = []) =>
    foundChats(rows, answer, words, new Set(gone)).map(({ title, excerpt, at }) => [title, excerpt, at.slice(8, 10)]);
  assert.deepEqual(found("BLANKET"), [["Blanket prices", null, "23"]]);
  const items = [{ id: "chat", title: "Setall", excerpt: "send the blanket samples", at: day(24) }, { id: a, title: "Old title", excerpt: "Our wool blanket is $129", at: day(22) }, { id: b, title: "Old title", excerpt: "a blanket for the flight", at: day(21) }];
  const all = [["Blanket prices", "Our wool blanket is $129", "22"], ["Setall", "send the blanket samples", "24"], ["Visa rules", "a blanket for the flight", "21"]];
  assert.deepEqual(found("blanket", { words: "blanket", items }), all, "with the title it has now");
  assert.deepEqual(found("blanket s", { words: "blanket", items }), [all[1]], "what still fits stays while the member types on");
  assert.deepEqual(found("blanket", { words: "blanket", items }, [b]), all.slice(0, 2), "not one that was deleted meanwhile");
  assert.deepEqual([fitsName("Chat apps", "app chat"), fitsName("Chat apps", ""), fitsName("Docs", "app")], [true, true, false]);
  assert.deepEqual([splitMatch("Our Wool blanket", "wool"), splitMatch("Our", "wool")], [["Our ", "Wool", " blanket"], ["Our", "", ""]]);
});

test("a row shows at once what this page started, and the server's word replaces it", () => {
  const sent = live({ [b]: { title: "New", at: "2026-12-22T08:00:00.000Z", running: true }, [c]: { held: true }, main: { running: true } });
  assert.deepEqual(groups({ mine: [job(a)], team: [] }, sent).recent.map(({ id, title, mark }) => [id, title, mark]), [[b, "New", "working"], [a, "A", null]]);
  const { recent: listed } = groups({ mine: [job(b, { title: "New report" }), job(a, { at: "2026-12-21T08:00:00.000Z" })], team: [] }, live({ [b]: { title: "New", at: "2026-12-22T08:00:00.000Z" } }));
  assert.deepEqual(listed.map(({ id, title, mark }) => [id, title, mark]), [[b, "New report", null], [a, "A", null]], "once, and still above what is older");
});

test("a row is marked only while something goes on or waits", () => {
  const states = ["working", "asks", "ready", "failed", "paused", "idle"] as const;
  const marks = (open?: string) => groups({ mine: states.map((state, index) => job(String(index).repeat(24), { state, at: `2026-12-2${9 - index}T08:00:00.000Z` })), team: [] }, new Map(), { open }).recent.map(({ mark }) => mark);
  assert.deepEqual(marks(), ["working", "asks", "unread", "failed", null, null]);
  assert.deepEqual([marks("2".repeat(24))[2], marks("3".repeat(24))[3]], [null, null], "what is open is being read");
  assert.deepEqual([waitingMark([null, "working"]), waitingMark(["unread", "asks"]), waitingMark(["working", "unread"]), waitingMark(["unread", "failed"])], [null, "asks", "unread", "failed"]);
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
  const broke = [...said, message("assistant", "I hit an error while handling your request. Please try again.\n\nError id: evt_1", "2026-12-20T08:30:00Z")];
  assert.deepEqual([mainChatMark({ messages: broke }, "2026-12-20T08:00:05Z"), mainChatMark({ messages: broke }, "2026-12-20T08:30:00Z")], ["failed", null], "until it was read");
  assert.equal(mainChatMark({ messages: said, running: { messageId: "x" } }, ""), "working");
  const asks = [...said, message("assistant", `Which one?\n\n1. Yes\n2. No\n${promptAnswers("i1", ["yes", "no"])}`, "2026-12-20T09:00:00Z")];
  assert.equal(mainChatMark({ messages: asks }, "2026-12-21T08:00:00Z"), "asks", "also once it was read");
  assert.equal(mainChatMark({ messages: [...asks, message("user", "Yes", "2026-12-20T09:01:00Z")] }, "2026-12-21T08:00:00Z"), null);
});
