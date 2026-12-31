import assert from "node:assert/strict";
import { test } from "node:test";

import { noteMainChatLeft, noteMainChatRead, readMainChat } from "./main-chat-read";

test("the main chat is unread only for what came after the member last saw it", async (t) => {
  const kept = new Map<string, string>();
  let blocked = false;
  const storage = {
    getItem: (key: string) => { if (blocked) throw new Error("blocked"); return kept.get(key) ?? null; },
    setItem: (key: string, value: string) => { if (blocked) throw new Error("blocked"); kept.set(key, value); },
  };
  Object.assign(globalThis, { window: { localStorage: storage } });
  t.after(() => { delete (globalThis as { window?: unknown }).window; });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T12:00:00Z") });
  let status = 200;
  const messages: object[] = [], asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => { asked.push(url); return Response.json({ messages }, { status }); });
  const reply = (at: string) => messages.push({ id: at, role: "assistant", parts: [{ type: "text", text: "Done." }], metadata: { at } });
  const mark = async (orgId = "org") => (await readMainChat(orgId)).mark;

  reply("2026-12-20T08:00:00Z");
  assert.equal(await mark(), null, "the first visit starts with nothing unread");
  reply("2026-12-20T09:00:00Z");
  assert.deepEqual([await mark(), await mark()], ["unread", "unread"], "until they look");
  assert.equal(await mark("other"), null, "each team has its own");
  noteMainChatRead("org", "2026-12-20T09:00:00Z");
  noteMainChatRead("org", "2026-12-20T08:00:00Z");
  assert.equal(await mark(), null);

  // The reply that was just streamed there was seen, although the page never learned when it was written.
  reply("2026-12-20T12:00:00Z");
  noteMainChatLeft();
  assert.equal(await mark(), null);
  t.mock.timers.tick(6_000);
  assert.equal(await mark(), null);
  reply("2026-12-20T12:00:05Z");
  assert.equal(await mark(), "unread");

  blocked = true;
  assert.equal(await mark(), null, "without storage nothing is claimed");
  assert.ok(asked.every((url) => url.includes("unread")), "looking from outside is not reading");
  status = 500;
  await assert.rejects(mark());
});
