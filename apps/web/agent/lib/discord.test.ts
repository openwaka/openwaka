import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createReminder, db, ensureChat, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { connectorTools } from "../tools/connectors";
import { publishDocTool } from "../tools/docs";
import { chatAudience, discordNeedsReview, principalCacheKey } from "./chat-audience";
import { traceDimensions } from "./agent-trace";
import { fixture } from "./discord-fixture";
import { consumeDailyExternalTurn } from "./discord-external-quota";
import { DISCORD_REFUSAL } from "./discord-refusal";
import { reminderChannelName, reminderChatOf } from "./identity";
import { memoryGrant } from "./memory-scope";
import { isExternalDiscordSender, requireMember, sameInteractiveRequester } from "./tool-support";
import { dispatchDueReminders } from "./scheduled-run";
import { sandboxSpace } from "./workspace";

after(() => db.$client.end());

test("Discord DMs require a current binding and a team with the flag enabled", async t => {
  const f = await fixture(t);
  assert.equal(await f.message(f.dm, f.guest), undefined);
  assert.equal(f.calls[0].content, DISCORD_REFUSAL.dmUnlinked.en);
  const entry = await f.message(f.dm);
  assert.ok(entry);
  assert.equal(entry.auth.attributes.memberId, f.memberId);
  assert.equal(reminderChannelName(entry.auth.authenticator), "Discord");
  assert.equal(traceDimensions(entry.auth)?.["waka.chat_type"], "p2p");
  assert.deepEqual(reminderChatOf(entry.auth), { platform: "discord", channelId: f.dm, chatType: "p2p" });
  const auth = { current: entry.auth };
  assert.equal((await chatAudience(auth)).audience, "direct");
  const turn = f.turn();
  await turn.emit("turn.started");
  await turn.reply("hello");
  assert.equal(f.calls.at(-1)?.content, "hello");
  await db.delete(tables.discordBinding).where(eq(tables.discordBinding.memberId, f.memberId));
  assert.equal((await chatAudience(auth)).audience, "unknown");
  await assert.rejects(requireMember(auth), /Discord/);
  await turn.reply("blocked");
  assert.equal(f.calls.length, 2);
});

test("disabled guilds and disabled DMs are silent and unconfigured endpoints are unavailable", async t => {
  const f = await fixture(t);
  process.env.WAKA_FLAG_DISCORD_CHANNEL = "off";
  await f.message();
  await f.message(f.dm);
  await f.message(f.dm, f.guest);
  await f.interaction(f.thread, f.user);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.deliveries, []);
  delete process.env.DISCORD_BOT_TOKEN;
  assert.equal((await f.interaction(f.dm, f.user)).status, 503);
});

test("only addressed messages dispatch and internal threads inherit a private parent", async t => {
  const f = await fixture(t);
  f.settings.private = true;
  f.settings.threadType = 12;
  assert.equal(await f.message(f.thread, f.user, false), undefined);
  assert.equal(await f.message(f.thread, f.guest), undefined);
  assert.equal(f.calls[0].content, DISCORD_REFUSAL.membersOnly.en);
  const entry = await f.message();
  assert.ok(entry);
  const room = await chatAudience({ current: entry.auth });
  assert.equal(room.audience, "internal");
  assert.equal(traceDimensions(entry.auth)?.["waka.chat_type"], "group");
  assert.equal(discordNeedsReview(room), false);
  assert.deepEqual(reminderChatOf(entry.auth), { platform: "discord", channelId: f.parent, chatType: "group" });
  const turn = f.turn();
  assert.equal((await sandboxSpace(turn.tool.session.auth)).kind, "org");
  assert.equal(await memoryGrant("personal", turn.session.auth, turn.tool.abortSignal), undefined);
  await turn.emit("turn.started");
  await turn.reply("hello");
  assert.equal(f.calls.at(-1)?.channel, f.thread);
});

test("members-only refusals share a window across senders and paused channels block members", async t => {
  const f = await fixture(t);
  await f.message(f.thread, f.guest);
  await f.message(f.thread, f.guest);
  assert.deepEqual(f.calls.map(c => c.content), [DISCORD_REFUSAL.membersOnly.en]);
  await db.update(tables.discordConnection).set({ allowExternalChannels: false }).where(eq(tables.discordConnection.guildId, f.guild));
  assert.equal(await f.message(f.parent), undefined);
  assert.equal(f.calls.at(-1)?.content, DISCORD_REFUSAL.paused.en);
  assert.deepEqual(f.deliveries, []);
});

test("Eve-created threads keep the parent policy and preview in DM before posting", async t => {
  const f = await fixture(t);
  f.settings.create = true;
  const entry = await f.message(f.parent);
  assert.ok(entry);
  assert.equal(entry.auth.attributes.discordThreadId, f.thread);
  assert.equal(entry.auth.attributes.discordChannelId, f.parent);
  assert.equal(discordNeedsReview(await chatAudience({ current: entry.auth })), true);
  const turn = f.turn();
  await turn.emit("turn.started");
  await turn.reply("preview me");
  assert.deepEqual(f.calls.map(c => c.channel), [f.dm]);
  assert.equal(f.calls[0].embeds?.[0].description, "preview me");
});

test("external service users have separate sessions, team-only files, read-only Docs and memory, and no personal accounts", async t => {
  const f = await fixture(t);
  await f.policy();
  const first = await f.message(f.thread, f.guest);
  const other = await f.message(f.thread, f.role);
  assert.ok(first && other);
  assert.notEqual(first.address, other.address);
  assert.equal(sameInteractiveRequester(first.auth, first.auth), true);
  assert.equal(sameInteractiveRequester(first.auth, other.auth), false);
  assert.notEqual(principalCacheKey(first.auth), principalCacheKey(other.auth));
  const { tool, session, emit, reply } = f.turn(first);
  assert.equal(isExternalDiscordSender(session.auth), true);
  assert.deepEqual(await requireMember(session.auth), { orgId: f.orgId, userId: null, memberId: null });
  assert.deepEqual(await sandboxSpace(tool.session.auth), { kind: "org", organizationId: f.orgId });
  assert.equal(await memoryGrant("personal", session.auth, tool.abortSignal), undefined);
  assert.deepEqual(await memoryGrant("channel", session.auth, tool.abortSignal), {
    scope: [f.orgId, "discord", f.guild, f.parent], writable: false,
  });
  assert.equal((await memoryGrant("organization", session.auth, tool.abortSignal))?.writable, false);
  await assert.rejects(async () => publishDocTool().execute({ title: "test", markdown: "text" }, tool), /member/);
  const connectors = connectorTools({ NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "fixture" }, tool.session)!;
  await assert.rejects(async () => connectors.connector_connect.execute({ service: "github", scope: "personal" }, tool), /direct chat/);
  await emit("turn.started");
  await reply("sent");
  assert.deepEqual(f.calls.map(c => c.channel), [f.thread]);
  await db.delete(tables.discordChannelPolicy).where(eq(tables.discordChannelPolicy.guildId, f.guild));
  await assert.rejects(requireMember(session.auth), /Discord/);
  await reply("blocked");
  assert.equal(f.calls.length, 1);
});

test("role filter applies before quota, rechecks live roles and never grants access after revocation", async t => {
  const f = await fixture(t);
  f.settings.threadType = 10;
  await f.policy([f.role]);
  process.env.DISCORD_DAILY_EXTERNAL_TURNS = "1";
  assert.equal(await f.message(f.thread, f.guest), undefined);
  assert.equal(f.calls.at(-1)?.content, DISCORD_REFUSAL.roleRequired.en);
  const accepted = await f.message(f.thread, f.guest, true, [f.role]);
  assert.ok(accepted);
  const auth = { current: accepted.auth };
  assert.equal((await chatAudience(auth)).teamAllowed, true);
  f.settings.roles = [];
  assert.equal((await chatAudience(auth)).teamAllowed, false);
  await assert.rejects(requireMember(auth), /Discord/);
  assert.equal(await f.message(f.parent, f.guest, true, [f.role]), undefined);
  assert.equal(f.calls.at(-1)?.content, DISCORD_REFUSAL.quotaExceeded.en);
});

test("UTC quota is atomic and resets only when the next day starts", async t => {
  const f = await fixture(t);
  process.env.DISCORD_DAILY_EXTERNAL_TURNS = "2";
  const results = await Promise.all(Array.from({ length: 6 }, () => consumeDailyExternalTurn(f.orgId)));
  assert.equal(results.filter(Boolean).length, 2);
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, f.orgId));
  assert.equal(await consumeDailyExternalTurn(f.orgId), true);
});

test("signed commands and HITL answers authenticate the presser and only commands spend quota", async t => {
  const f = await fixture(t);
  assert.equal((await f.interaction(f.thread, f.user, undefined, undefined, true)).status, 401);
  await f.interaction(f.thread, f.guest);
  assert.equal(f.deliveries.length, 0);
  await f.policy([f.role]);
  process.env.DISCORD_DAILY_EXTERNAL_TURNS = "1";
  await f.interaction(f.thread, f.guest);
  const button = { custom_id: 'eve_input:["q","yes"]', style: 1, label: "Yes" };
  await f.interaction(f.thread, f.guest, button, f.role);
  assert.equal(sameInteractiveRequester(f.deliveries[0].auth, f.answers[0]), true);
  f.settings.roles = [];
  await f.interaction(f.thread, f.guest, button, f.role);
  assert.equal(f.answers.length, 1);
});

for (const mode of ["dm", "preview", "auto", "revoked"] as const) {
  test(`Discord scheduled delivery honors the current destination and new post settings (${mode})`, async t => {
    const f = await fixture(t);
    const personal = mode === "dm";
    const service = mode === "auto" || mode === "revoked";
    if (service) await f.policy();
    const connection = await db.query.discordConnection.findFirst({ where: { guildId: f.guild } });
    const channelId = personal ? f.dm : f.parent;
    const chat = await ensureChat({ organizationId: f.orgId, platform: "discord", channelId,
      threadRootId: service ? connection!.id : f.memberId, chatType: personal ? "p2p" : "group" });
    const at = new Date(Date.now() - 60_000);
    const reminder = await createReminder({ organizationId: f.orgId, createdByUserId: service ? null : f.userId,
      chatId: chat.id, title: "Digest", instruction: "Check updates", visibility: personal ? "personal" : "org", timeZone: "UTC",
      schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [reminder.id] });
    assert.equal(jobs.length, 1);
    const { auth } = jobs[0];
    const turn = f.turn({ auth, address: channelId, state: { guildId: personal ? null : f.guild, channelId,
      applicationId: null, conversationId: "channel" } });
    await turn.emit("turn.started");
    if (mode === "revoked") await db.delete(tables.discordChannelPolicy).where(eq(tables.discordChannelPolicy.guildId, f.guild));
    await turn.reply("digest");
    await turn.emit("turn.settled", { outcome: "completed" });
    const segment = await db.query.message.findFirst({ where: { id: String(Reflect.get(auth.attributes, "scheduledSegmentId")) } });
    assert.equal(segment?.status, mode === "revoked" ? "failed" : "done");
    assert.deepEqual(f.calls.map(c => c.channel), mode === "revoked" ? [] : [mode === "auto" ? f.parent : f.dm]);
  });
}

test("reviewed guild approvals use a private native prompt and restore only the requester's guild identity", async t => {
  const f = await fixture(t);
  const entry = await f.message();
  assert.ok(entry);
  const turn = f.turn();
  await turn.emit("turn.started");
  await turn.emit("interaction.opened", { interactionId: "q", subject: { turnId: turn.session.turn.id },
    request: { kind: "approval", prompt: "Approve?", options: [{ id: "approve", label: "Yes" }] } });
  assert.deepEqual(f.calls.map(c => c.channel), [f.dm]);
  const card = f.calls[0];
  const button = card.components![0].components[0];
  await f.interaction(f.dm, f.guest, button, card.id);
  assert.equal(f.answers.length, 0);
  await f.interaction(f.dm, f.user, button, card.id);
  assert.equal(f.answers[0].attributes.discordThreadId, f.thread);
  assert.ok(sameInteractiveRequester(entry.auth, f.answers[0]));
});
