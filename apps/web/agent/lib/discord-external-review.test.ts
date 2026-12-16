import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { after, test, type TestContext } from "node:test";
import { db, readDoc, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { removeDiscordConnection } from "../../lib/discord-connection";
import { publishDocTool } from "../tools/docs";
import sendFile from "../tools/send_file";
import {
  DISCORD_EXT_REVIEW_POST_ACTION_ID, DISCORD_EXT_REVIEW_REJECT_ACTION_ID, isExternalDiscordTurn,
} from "./discord-external-review";
import { fixture } from "./discord-fixture";
import { claimPublicDiscordRefusal } from "./discord-refusal";

after(() => db.$client.end());

async function staged(t: TestContext) {
  const f = await fixture(t);
  await f.message();
  const turn = f.turn();
  await turn.emit("turn.started");
  assert.equal(await isExternalDiscordTurn(f.orgId, turn.session.id, turn.session.turn.id), true);
  const doc = await publishDocTool(() => f.blobs, "https://example.test").execute({ title: "Findings", markdown: "Hello" }, turn.tool);
  assert.ok("url" in doc);
  const docId = new URL(doc.url).pathname.split("/").at(-1)!;
  const visibility = async () => (await readDoc({ docId, userId: f.userId })).doc.visibility;
  assert.equal(await visibility(), "team");
  await sendFile.execute({ path: "test.txt" }, turn.tool);
  assert.deepEqual(f.calls, []);
  const files = async () => (await readdir(f.directory)).filter(name => name !== "objects");
  assert.equal((await files()).length, 1);
  const publicPosts = () => f.calls.filter(call => call.channel !== f.dm);
  async function click(post = true, sender = f.user) {
    const card = f.calls.find(c => c.components?.length);
    const button = card?.components?.[0].components[post ? 0 : 1];
    assert.ok(card && button);
    assert.ok(button.custom_id.length <= 100);
    assert.ok(button.custom_id.includes(post ? DISCORD_EXT_REVIEW_POST_ACTION_ID : DISCORD_EXT_REVIEW_REJECT_ACTION_ID));
    assert.equal(button.style, post ? 3 : 4);
    const response = await f.interaction(f.dm, sender, button, card.id);
    assert.equal(response.status, 200);
    assert.deepEqual(f.answers, []);
  }
  return { ...f, ...turn, doc, visibility, files, click, publicPosts };
}

test("private preview shows destination, file and Doc warning, Post releases the entire draft exactly once", async t => {
  const f = await staged(t);
  const text = "x".repeat(1999) + "😀" + "y".repeat(2001) + " " + f.doc.url;
  await f.reply(text);
  await f.emit("turn.settled", { outcome: "completed" });
  assert.deepEqual(f.publicPosts(), []);
  assert.equal(f.calls[0].file, "file contents");
  const preview = f.calls.at(-1)!;
  assert.match(preview.content!, /public/);
  assert.ok(preview.content!.includes(f.thread));
  assert.equal(preview.components?.[0].components[0].label, "Post to #news");
  assert.equal(await f.visibility(), "team");
  await Promise.all([f.click(), f.click()]);
  assert.equal(await f.visibility(), "public");
  const messages = f.publicPosts().filter(c => c.content);
  assert.ok(messages.every(c => c.channel === f.thread && c.content!.length <= 2000 && c.content!.isWellFormed()));
  assert.equal(messages.map(c => c.content).join(""), text);
  assert.deepEqual(f.publicPosts().filter(c => c.file).map(c => c.file), ["file contents"]);
  assert.deepEqual(await f.files(), []);
  assert.equal(f.calls.at(-1)?.method, "PATCH");
  assert.equal(f.calls.at(-1)?.content, "Approved");
  assert.deepEqual(f.calls.at(-1)?.components, []);
});

test("Reject leaves the Doc private, removes staged blobs and retires the buttons on a files-only turn", async t => {
  const f = await staged(t);
  await f.emit("turn.settled", { outcome: "completed" });
  await f.click(false);
  await f.click();
  assert.equal(await f.visibility(), "team");
  assert.deepEqual(await f.files(), []);
  assert.deepEqual(f.publicPosts(), []);
  assert.equal(f.calls.at(-1)?.content, "Rejected");
  assert.deepEqual(f.calls.at(-1)?.components, []);
});

test("a different Discord user cannot consume the review or post", async t => {
  const f = await staged(t);
  await f.reply("draft");
  await f.click(true, f.guest);
  await f.click(false, f.guest);
  assert.deepEqual(f.publicPosts(), []);
  assert.equal(await f.visibility(), "team");
  await f.click();
  assert.equal(await f.visibility(), "public");
});

for (const reason of ["paused", "disconnected", "unlinked", "disabled", "expired"] as const) {
  test(`rejects approval after the review becomes ${reason}`, async t => {
    const f = await staged(t);
    await f.reply("draft");
    const guild = eq(tables.discordConnection.guildId, f.guild);
    if (reason === "paused") await db.update(tables.discordConnection).set({ allowExternalChannels: false }).where(guild);
    if (reason === "disconnected") await removeDiscordConnection(f.orgId, f.guild);
    if (reason === "unlinked") await db.delete(tables.discordBinding).where(eq(tables.discordBinding.memberId, f.memberId));
    if (reason === "disabled") process.env.WAKA_FLAG_DISCORD_CHANNEL = "off";
    if (reason === "expired") await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) })
      .where(eq(tables.chatStateCache.keyPrefix, "openwaka:discord-review:" + f.orgId));
    await f.click();
    assert.deepEqual(f.publicPosts(), []);
    assert.equal(await f.visibility(), "team");
    if (reason === "expired" || reason === "disconnected") assert.deepEqual(await f.files(), []);
  });
}

test("a failed DM never falls back to the original channel", async t => {
  const f = await staged(t);
  f.settings.failDm = true;
  await f.reply("draft");
  await f.emit("turn.settled", { outcome: "completed" });
  assert.deepEqual(f.calls, []);
  assert.equal(await f.visibility(), "team");
  assert.deepEqual(await f.files(), []);
});

test("a failed publication rolls back the Doc and does not replay the draft", async t => {
  const f = await staged(t);
  await f.reply("draft");
  f.settings.failSend = true;
  await f.click();
  f.settings.failSend = false;
  await f.click();
  assert.deepEqual(f.publicPosts(), []);
  assert.equal(await f.visibility(), "team");
  assert.deepEqual(await f.files(), []);
});

test("failed turns discard pending files and never send an error to the external channel", async t => {
  const f = await staged(t);
  await f.emit("turn.settled", { outcome: "failed" });
  assert.deepEqual(await f.files(), []);
  assert.deepEqual(f.publicPosts(), []);
  assert.equal(await f.visibility(), "team");
});

test("a concurrent refusal wins once per room and thread until the ten-minute window expires", async t => {
  const f = await fixture(t);
  const claim = () => claimPublicDiscordRefusal(f.orgId, f.parent, f.thread);
  assert.equal((await Promise.all([claim(), claim(), claim()])).filter(Boolean).length, 1);
  assert.ok(await claimPublicDiscordRefusal(f.orgId, f.parent, f.parent));
  const keyPrefix = "openwaka:discord-refusal:" + f.orgId;
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix } });
  assert.ok(Math.abs(row!.expiresAt!.getTime() - Date.now() - 600_000) < 5_000);
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.keyPrefix, keyPrefix));
  assert.ok(await claim());
});
