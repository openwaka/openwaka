import { db, tables } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { expireFirstQuestions, keepFirstQuestion, takeFirstQuestion } from "./first-question";

process.env.CHANNEL_SECRET_KEY = randomUUID();

const sender = randomUUID();
const keyPrefix = "openwaka:first-question";
const cacheKey = createHash("sha256").update(JSON.stringify(["telegram", sender])).digest("hex");
const row = () => db.query.chatStateCache.findFirst({ where: { keyPrefix, cacheKey } });
const keep = (text: string, files = false) => keepFirstQuestion("telegram", sender, text, files);
const take = () => takeFirstQuestion("telegram", sender);
after(() => db.$client.end());

test("the last text is sealed for an hour, even for a greeting, and only one link can take it", async () => {
  await keep("previous");
  await keep("  private message  ");
  const stored = await row();
  assert.ok(stored?.expiresAt && Math.abs(stored.expiresAt.getTime() - Date.now() - 3600000) < 10000);
  assert.deepEqual(Object.keys(JSON.parse(stored.value)), ["sealed"]);
  assert.ok(!stored.value.includes("private message"));
  assert.deepEqual((await Promise.all(Array.from({ length: 8 }, take))).filter(Boolean), [{ text: "private message" }]);
  assert.equal(await row(), undefined);
  for (const text of ["hi", "你好", "yes", "no", "🙏", "x".repeat(4000)]) {
    await keep(text);
    assert.deepEqual(await take(), { text });
  }
});

test("a file or oversized message replaces the previous text with a single-use marker", async () => {
  for (const text of ["", "caption", "x".repeat(4001)]) {
    await keep("earlier question");
    await keep(text, text.length <= 4000);
    assert.deepEqual(JSON.parse((await row())!.value), { sealed: null });
    assert.equal(await take(), "lost");
    assert.equal(await take(), null);
  }
});

test("empty messages and protocol commands leave each channel and sender's own text alone", async () => {
  const commands = {
    telegram: ["/start", "/start@Bot", "/start payload", "/start@Bot payload", "/confirm_move", "/cancel_move@bot"],
    whatsapp: ["WAKA-1234-5678", "CONFIRM MOVE", "cancel move", "确认迁移", "取消迁移", "CONFIRMAR", "CANCELAR"],
    imessage: ["Link IMSG-1234-5678-1234-5678"],
  };
  const other = randomUUID();
  await keepFirstQuestion("telegram", other, "other", false);
  const channels = Object.keys(commands) as (keyof typeof commands)[];
  for (const channel of channels) {
    await keepFirstQuestion(channel, sender, channel, false);
    for (const text of ["   ", ...commands[channel]]) await keepFirstQuestion(channel, sender, text, false);
  }
  for (const channel of channels) assert.deepEqual(await takeFirstQuestion(channel, sender), { text: channel });
  assert.deepEqual(await takeFirstQuestion("telegram", other), { text: "other" });
});

test("expired text cannot run and the reminder sweep deletes it", async () => {
  await keep("expired");
  await db.update(tables.chatStateCache).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(tables.chatStateCache.cacheKey, cacheKey));
  assert.equal(await take(), null);
  assert.ok(await row());
  await expireFirstQuestions();
  assert.equal(await row(), undefined);
});

test("a missing key or unreadable ciphertext does not block linking or log the text", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  await keep("private");
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: "short" });
  assert.equal(await take(), null);
  await keep("private");
  assert.equal(await row(), undefined);
  assert.equal(warn.mock.callCount(), 2);
  assert.ok(!JSON.stringify(warn.mock.calls.map(call => call.arguments)).includes("private"));
});
