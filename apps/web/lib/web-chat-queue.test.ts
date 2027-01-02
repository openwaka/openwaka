import assert from "node:assert/strict";
import { test } from "node:test";
import type { UIMessage } from "ai";
import { activeProgress, alternateSend, longPasteFile, nextQueued, preferredMode, queuedUser, restorePaste, withOpenCard, withSteers } from "./web-chat-queue";

const first = { id: "1", text: "first", files: [], createdAt: 1 };
const second = { ...first, id: "2", text: "second" };

test("the queue waits for a clean idle state and Stop preserves all items", () => {
  const queue = [first, second];
  const idle = { busy: false, pending: false, paused: false, activePromptId: null };
  for (const block of [{ busy: true }, { pending: true }, { paused: true }, { activePromptId: "approval" }]) {
    assert.equal(nextQueued(queue, { ...idle, ...block }), undefined);
    assert.deepEqual(queue, [first, second]);
  }
  assert.equal(nextQueued(queue, idle), first);
  assert.equal(nextQueued(queue.slice(1), idle), second);
  assert.equal(nextQueued([], idle), undefined);
});

test("only Command/Control + Shift + Enter switches the send mode once", () => {
  assert.equal(preferredMode(), "steer");
  const key = { key: "Enter", shiftKey: true, ctrlKey: false, metaKey: false };
  assert.ok(alternateSend({ ...key, ctrlKey: true }));
  assert.ok(alternateSend({ ...key, metaKey: true }));
  assert.ok(!alternateSend(key));
  assert.ok(!alternateSend({ ...key, ctrlKey: true, shiftKey: false }));
  assert.ok(!alternateSend({ ...key, metaKey: true, key: "Tab" }));
});

test("optimistic steers keep attachments and never duplicate SDK or history messages", () => {
  const original = queuedUser(first);
  const file = { type: "file", url: "/upload", filename: "sales.txt", mediaType: "text/plain" } as const;
  const steer = queuedUser({ ...second, files: [file] });
  const answer: UIMessage = { id: "answer", role: "assistant", parts: [{ type: "text", text: "Done" }] };
  assert.deepEqual(steer.parts, [file, { type: "text", text: "second" }]);
  assert.deepEqual(withSteers([original], [steer]), [original, steer]);
  const visible = withSteers([original, answer], [steer]);
  assert.deepEqual(visible, [original, steer, answer]);
  assert.equal(withSteers(visible, [steer]), visible);
});

test("a queued message keeps its model and its run, and what only an immediate send carries joins them", () => {
  assert.equal("metadata" in queuedUser(first), false);
  assert.deepEqual(queuedUser({ ...first, modelTier: "smart" }), {
    id: "1", role: "user", parts: [{ type: "text", text: "first" }], metadata: { modelTier: "smart" },
  });
  const both = { ...first, run: "run-1", modelTier: "smart" } as const;
  assert.deepEqual(queuedUser(both).metadata, { run: "run-1", modelTier: "smart" });
  assert.deepEqual(queuedUser(both, { open: "card" }).metadata, { run: "run-1", modelTier: "smart", open: "card" });
  assert.equal(nextQueued([both], { busy: false, pending: false, paused: false, activePromptId: null })?.modelTier, "smart");
});

test("long paste counts CRLF lines once, avoids duplicate names and restores selected text inline", async () => {
  const text = "x".repeat(2000);
  assert.equal(longPasteFile(text.slice(1), []), undefined);
  assert.equal(longPasteFile("line\r\n".repeat(28), []), undefined);
  assert.equal(longPasteFile("line\r\n".repeat(29), [])?.name, "pasted-text.txt");
  const file = longPasteFile(text, ["pasted-text.txt", "pasted-text-2.txt"]);
  assert.equal(file?.name, "pasted-text-3.txt");
  assert.equal(file?.type, "text/plain");
  assert.equal(await file?.text(), text);
  const paste = { text, draft: "a-b", start: 1, end: 2 };
  assert.deepEqual(restorePaste("a-b", paste, 3), { value: "a" + text + "b", caret: 2001 });
  assert.equal(restorePaste("new", paste, 3).value, "new" + text);
});

test("a cut stream after a finished acknowledgment still has a pending step", () => {
  const message: UIMessage = { id: "answer", role: "assistant", parts: [
    { type: "text", state: "done", text: "I’ll check." },
    { type: "data-task", id: "progress", data: { status: "in_progress", title: "Reading a file…" } },
  ] };
  assert.equal(activeProgress(message), "Reading a file…");
  message.parts[1] = { type: "data-task", id: "progress", data: { status: "complete", title: "" } };
  assert.equal(activeProgress(message), undefined);
});

test("a displaced card appears once without moving the stored reply or requiring a new server", () => {
  const card: UIMessage = { role: "assistant", id: "card", parts: [{ type: "text", text: "Approve?" }] };
  const update: UIMessage = { role: "assistant", id: "update", parts: [{ type: "text", text: "News" }] };
  const history = [card, update];
  assert.deepEqual(withOpenCard(history, { id: card.id }), [update, card]);
  assert.deepEqual(history, [card, update]);
  assert.equal(withOpenCard(history, undefined), history);
  assert.deepEqual(withOpenCard([update], { id: card.id }), [update]);
  const restored = withOpenCard([update], { id: card.id, text: "Approve?", at: "then" });
  assert.deepEqual(restored, [update, { ...card, metadata: { at: "then" } }]);
});
