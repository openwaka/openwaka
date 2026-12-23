import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { slackChannelSettingsPrompt, slackChannelSettingsTools, slackReplyAllPrompt } from "../tools/slack_channel_settings";
import { DEFAULT_SLACK_CHANNEL_POLICY } from "../../lib/slack-channel-policy";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

type Approval = { request: (arg: unknown) => Promise<unknown>; prompt: (arg: unknown) => string };
type Run = (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;

async function setup(t: TestContext, role = "admin") {
  const workspace = await slackWorkspace(t);
  const { orgId, userId, memberId } = workspace;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  await db.update(tables.member).set({ role }).where(eq(tables.member.id, memberId));
  const previous = globalThis.fetch;
  const external = [{ id: "CACME", name: "acme-partners", is_member: true, is_shared: true, is_ext_shared: true }];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith("/conversations.list")) {
      return Response.json({ ok: true, channels: [
        { id: "CGENERAL", name: "general", is_member: true },
        ...external,
        { id: "CNOTJOINED", name: "random", is_member: false },
      ], response_metadata: { next_cursor: "" } });
    }
    return previous(input, init);
  });
  const current = memberAuth("waka-web", { orgId, userId, memberId });
  const session = { id: "session", turn: { id: "turn" }, auth: { current, initiator: current } };
  const tools = slackChannelSettingsTools();
  const list = tools.slack_channel_settings.execute as unknown as Run;
  const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");
  const context = new ContextContainer();
  const raw = tools.update_slack_channel_settings.approval as unknown as Approval;
  const approval: Approval = {
    request: input => contextStorage.run(context, () => raw.request(input)),
    prompt: input => contextStorage.run(context, () => raw.prompt(input)),
  };
  const execute = tools.update_slack_channel_settings.execute as unknown as Run;
  const update: Run = (input, ctx) => contextStorage.run(context, () => execute(input, ctx));
  return { ...workspace, session, list, update, approval, external };
}

test("the approval card shows each setting's change in the admin's language", () => {
  const room = { id: "CACME", name: "acme", isPrivate: false, isExternal: true, policy: DEFAULT_SLACK_CHANNEL_POLICY };
  assert.equal(slackChannelSettingsPrompt(room, { channel: "acme", threadReplyMode: "auto" }, "zh"),
    "修改 Waka 在 #acme 的发送方式？\n线程里的回复: 先确认 → 直接发送\n新发的消息: 先确认\n这个频道有团队外的人，能看到 Waka 发的内容。");
  assert.equal(slackChannelSettingsPrompt({ ...room, isExternal: false }, { channel: "acme", threadReplyMode: "auto", newPostsMode: "auto" }, "en"),
    "Change how Waka posts in #acme?\nReplies in threads: Review first → Post directly\nNew messages: Review first → Post directly");
});

test("an admin lists joined channels and changes one after approval", async t => {
  const f = await setup(t);
  const listed = await f.list({}, { session: f.session });
  const channels = listed.externalChannels as { id: string; threadReplyMode: string }[];
  assert.deepEqual(channels.map(c => [c.id, c.threadReplyMode]), [["CACME", "preview"]]);
  assert.deepEqual(listed.otherChannels, [{ id: "CGENERAL", name: "general", defaultModel: null, replyWithoutMention: false }]);
  const internal = await f.approval.request({ session: f.session, callId: "internal", toolInput: { channel: "general", threadReplyMode: "auto" } });
  assert.match(String((internal as { reason: string }).reason), /no people from outside the team, so the setting does not apply/);
  await assert.rejects(f.update({ channel: "CGENERAL", threadReplyMode: "auto" }, { session: f.session, callId: "i2", approval: {} }), /does not apply/);

  const denied = await f.approval.request({ session: f.session, callId: "missing", toolInput: { channel: "random", threadReplyMode: "auto" } });
  assert.match(String((denied as { reason: string }).reason), /has not joined a Slack channel matching "random"/);

  const input = { channel: "#acme-partners", threadReplyMode: "auto", language: "en" };
  assert.equal(await f.approval.request({ session: f.session, callId: "call", toolInput: input }), "user-approval");
  assert.match(f.approval.prompt({ input, callId: "call" }), /^Change how Waka posts in #acme-partners\?\nReplies in threads: Review first → Post directly\nNew messages: Review first\n/);
  await assert.rejects(f.update(input, { session: f.session, callId: "call" }), /requires the admin's approval/);
  const result = await f.update(input, { session: f.session, callId: "call", approval: {} });
  assert.deepEqual([result.threadReplyMode, result.newPostsMode], ["auto", "preview"]);
  const saved = await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId, slackChannelId: "CACME" } });
  assert.deepEqual([saved?.threadReplyMode, saved?.newPostsMode, saved?.updatedByUserId], ["auto", "preview", f.userId]);

  await assert.rejects(f.update(input, { session: f.session, callId: "missing", approval: {} }), /fresh review/);
  assert.equal(await f.approval.request({ session: f.session, callId: "c2", toolInput:
    { channel: "CACME", newPostsMode: "auto", threadReplyMode: "preview" } }), "user-approval");
  const back = await f.update({ channel: "CACME", newPostsMode: "auto", threadReplyMode: "preview" }, { session: f.session, callId: "c2", approval: {} });
  assert.deepEqual([back.threadReplyMode, back.newPostsMode], ["preview", "auto"]);
});

test("a renamed channel keeps its approval when another channel takes its name", async t => {
  const f = await setup(t);
  const input = { channel: "acme-partners", newPostsMode: "auto" };
  const ctx = { session: f.session, callId: "rename", toolInput: input };
  assert.equal(await f.approval.request(ctx), "user-approval");
  f.external.push({ ...f.external[0], id: "COTHER" });
  f.external[0].name = "suppliers";
  assert.equal(await f.approval.request(ctx), "user-approval");
  await assert.rejects(f.update({ ...input, channel: "COTHER" }, { ...ctx, approval: {} }), /fresh review/);
  const result = await f.update(input, { ...ctx, approval: {} });
  assert.deepEqual(result.channel, { id: "CACME", name: "suppliers", isExternal: true });
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId, slackChannelId: "COTHER" } }), undefined);
});

test("replies cannot go back to review while outside people may ask Waka in the channel", async t => {
  const f = await setup(t);
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: (await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }))!.slackTeamId,
    slackChannelId: "CACME", allowExternalPrompt: true, threadReplyMode: "auto",
  });
  const input = { channel: "CACME", threadReplyMode: "preview" };
  const denied = await f.approval.request({ session: f.session, callId: "x", toolInput: input });
  assert.match(String((denied as { reason: string }).reason), /turn that off in Chat apps/);
  await assert.rejects(f.update(input, { session: f.session, callId: "x", approval: {} }), /turn that off in Chat apps/);
  assert.equal(await f.approval.request({ session: f.session, callId: "y", toolInput:
    { channel: "CACME", newPostsMode: "auto" } }), "user-approval");
  const posts = await f.update({ channel: "CACME", newPostsMode: "auto" }, { session: f.session, callId: "y", approval: {} });
  assert.deepEqual([posts.threadReplyMode, posts.newPostsMode], ["auto", "auto"]);
});

test("only admins in direct chats can configure Slack, and posting controls require the rollout", async t => {
  const f = await setup(t, "member");
  await assert.rejects(f.list({}, { session: f.session }), /Only team admins/);
  const change = { callId: "opt-in", toolInput: { channel: "general", replyWithoutMention: true } };
  await assert.rejects(f.approval.request({ ...change, session: f.session }), /Only team admins/);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  await assert.rejects(f.approval.request({ ...change, session: f.makeContext("CGENERAL").session }), /direct chat/);
  const modelsOnly = await f.list({}, { session: f.session });
  assert.equal(modelsOnly.externalChannelsAllowed, undefined);
  assert.equal(JSON.stringify(modelsOnly).includes("threadReplyMode"), false);
  const disabled = await f.approval.request({ session: f.session, callId: "posting", toolInput: { channel: "CACME", newPostsMode: "auto" } });
  assert.match((disabled as { reason: string }).reason, /not available for this team/);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const scheduled = { ...f.session.auth.current, attributes: { ...f.session.auth.current.attributes, scheduledOccurrenceId: "run" } };
  await assert.rejects(f.list({}, { session: { ...f.session, auth: { current: scheduled } } }), /only be changed in a direct chat/);
  await assert.rejects(f.update({ channel: "CACME" }, { session: f.session, approval: {} }), /replyWithoutMention, threadReplyMode or newPostsMode/);
});

test("approved channel model changes work in internal and external rooms even with posting controls off", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  for (const channel of ["CGENERAL", "CACME"]) {
    const input = { channel, defaultModel: "google/gemini-4-neon", language: "en" };
    const ctx = { session: f.session, callId: channel, toolInput: input };
    assert.equal(await f.approval.request(ctx), "user-approval");
    assert.match(f.approval.prompt(ctx), /Default model: Inherit default → Gemini 4 Neon/);
    await assert.rejects(f.update({ ...input, defaultModel: null }, { ...ctx, approval: {} }), /fresh review/);
    assert.equal((await f.update(input, { ...ctx, approval: {} })).defaultModel, input.defaultModel);
    const bad = await f.approval.request({ ...ctx, callId: channel + "bad", toolInput: { channel, defaultModel: "bad" } });
    assert.match((bad as { reason: string }).reason, /available model/);
  }
});

test("internal channel replies require approval with the cost in every language, even without external permissions", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  process.env.WAKA_MODEL_BASE_URL = "http://127.0.0.1:9";
  const input = { channel: "general", replyWithoutMention: true };
  const denied = await f.approval.request({ session: f.session, callId: "outside", toolInput: { ...input, channel: "CACME" } });
  assert.match((denied as { reason: string }).reason, /only available in internal Slack channels/);
  for (const [language, cost] of Object.entries({
    en: /Every other new message uses credits, even when Waka decides not to reply.*guests/,
    zh: /其他新消息.*消耗积分，即使最后决定不回复.*访客/,
    "pt-BR": /outras novas mensagens consomem créditos, mesmo quando ela decide não responder.*convidados/,
    de: /Jede andere neue Nachricht kostet Credits, auch wenn Waka nicht antwortet.*Gästen/,
  })) {
    const ctx = { session: f.session, callId: language, toolInput: { ...input, language } };
    assert.equal(await f.approval.request(ctx), "user-approval");
    assert.match(f.approval.prompt(ctx), cost);
  }
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId } }), undefined);
  const ctx = { session: f.session, callId: "en", approval: {} };
  await assert.rejects(f.update({ ...input, replyWithoutMention: false }, ctx), /fresh review/);
  assert.equal((await f.update(input, ctx)).replyWithoutMention, true);
  const list = await f.list({}, ctx);
  assert.deepEqual(list.otherChannels, [{ id: "CGENERAL", name: "general", defaultModel: null, replyWithoutMention: true }]);
  assert.doesNotMatch(JSON.stringify(list.externalChannels), /replyWithoutMention/);
  const off = { ...ctx, callId: "off", toolInput: { ...input, replyWithoutMention: false, language: "en" } };
  assert.equal(await f.approval.request(off), "user-approval");
  assert.match(f.approval.prompt(off), /Reply without an @mention: Off/);
  assert.equal((await f.update(off.toolInput, off)).replyWithoutMention, false);
});

test("one approved change covers all internal channels, states its scope and cost, and keeps exceptions", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  const saved = async () => [
    (await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }))?.replyWithoutMention,
    (await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId, slackChannelId: "CGENERAL" } }))?.replyWithoutMention,
  ];
  const request = (callId: string, toolInput: object, session: unknown = f.session) => f.approval.request({ session, callId, toolInput });
  const reason = async (callId: string, input: object) => String((await request(callId, input) as { reason: string }).reason);
  const input = { replyWithoutMentionInAllChannels: true, language: "en" };

  for (const mixed of [{ ...input, channel: "general" }, { ...input, replyWithoutMention: false }, { replyWithoutMention: true }]) {
    assert.match(await reason("mixed", mixed), /pass only replyWithoutMentionInAllChannels/);
  }
  // Saved now, "off" would only follow the switch and disappear once the switch is on.
  assert.match(await reason("early", { channel: "general", replyWithoutMention: false }), /change all channels first/);
  await assert.rejects(request("room", input, f.makeContext("CGENERAL").session), /direct chat/);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
  await assert.rejects(request("member", input), /Only team admins/);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));

  assert.equal(await request("on", input), "user-approval");
  assert.match(f.approval.prompt({ input, callId: "on" }), /^Reply without an @mention in all internal channels: Off → On\nIncludes channels Waka joins later\./);
  await assert.rejects(f.update(input, { session: f.session, callId: "on" }), /requires the admin's approval/);
  await assert.rejects(f.update({ ...input, replyWithoutMentionInAllChannels: false }, { session: f.session, callId: "on", approval: {} }), /fresh review/);
  assert.deepEqual(await saved(), [false, undefined], "nothing changes before approval");
  assert.deepEqual(await f.update(input, { session: f.session, callId: "on", approval: {} }),
    { ok: true, replyWithoutMentionInAllChannels: true, channelsWithOwnSetting: [] });
  assert.deepEqual(await saved(), [true, undefined]);
  assert.match(await reason("again", input), /already the setting/);

  const except = { channel: "general", replyWithoutMention: false, language: "en" };
  assert.equal(await request("except", except), "user-approval");
  assert.equal((await f.update(except, { session: f.session, callId: "except", approval: {} })).replyWithoutMention, false);
  assert.deepEqual(await saved(), [true, false], "a different value is an exception");
  const list = await f.list({}, { session: f.session });
  assert.equal(list.replyWithoutMentionInAllChannels, true);
  assert.deepEqual(list.otherChannels, [{ id: "CGENERAL", name: "general", defaultModel: null, replyWithoutMention: false }]);

  const follow = { channel: "general", replyWithoutMention: true, language: "en" };
  assert.equal(await request("follow", follow), "user-approval");
  assert.equal((await f.update(follow, { session: f.session, callId: "follow", approval: {} })).replyWithoutMention, true);
  assert.deepEqual(await saved(), [true, null], "a value equal to the switch follows it");

  const off = { replyWithoutMentionInAllChannels: false, language: "en" };
  assert.equal(await request("off", off), "user-approval");
  assert.equal(f.approval.prompt({ input: off, callId: "off" }), "Reply without an @mention in all internal channels: On → Off");
  assert.equal((await f.update(off, { session: f.session, callId: "off", approval: {} })).replyWithoutMentionInAllChannels, false);
  assert.deepEqual(await saved(), [false, null]);
});

test("the card for all channels states the scope, the cost and the exceptions in every language", () => {
  const room = (name: string, replyWithoutMention: boolean | null, isExternal = false) =>
    ({ id: name, name, isPrivate: false, isExternal, policy: { ...DEFAULT_SLACK_CHANNEL_POLICY, replyWithoutMention } });
  const all = [room("partners", false, true), room("finance", false), room("support", true), room("general", null)];
  for (const [locale, on] of Object.entries({
    en: [/internal channels: Off → On/, /channels Waka joins later/, /guests or people outside your company still need an @mention/, /skipped for free/, /uses credits, even when Waka doesn't reply/, /own setting: #finance$/],
    zh: [/所有内部频道.*关闭 → 开启/, /以后加入的频道/, /访客或公司外部人员的频道仍然需要 @/, /不消耗积分/, /消耗积分，即使 Waka 没有回复/, /单独设置的频道: #finance$/],
    "pt-BR": [/canais internos: Desativado → Ativado/, /entrar depois/, /convidados ou pessoas de fora da empresa continuam exigindo @menção/, /sem custo/, /consomem créditos, mesmo quando a Waka não responde/, /própria configuração: #finance$/],
    de: [/internen Kanälen.*Aus → Ein/, /später beitritt/, /Gästen oder Personen außerhalb Ihres Unternehmens brauchen weiterhin eine @Erwähnung/, /kostenlos/, /kostet Credits, auch wenn Waka nicht antwortet/, /eigener Einstellung: #finance$/],
  })) {
    const card = slackReplyAllPrompt(all, true, locale as "en");
    for (const text of on) assert.match(card, text, locale);
    const off = slackReplyAllPrompt(all, false, locale as "en");
    assert.match(off, /#support$/);
    assert.doesNotMatch(off, /partners|finance|general/, "only channels that keep replying");
  }
});
