import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { inferApprovalLocale, SLACK_CHANNEL_COPY } from "@waka/protocol/approval-copy";
import { DICTIONARY } from "../../lib/i18n";
import { LOCALES } from "../../lib/locale";
import slackSettings, { slackChannelSettingsPrompt, slackChannelSettingsTools, slackReplyAllPrompt } from "../tools/slack_channel_settings";
import { DEFAULT_SLACK_CHANNEL_POLICY } from "../../lib/slack-channel-policy";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import { approvalCard } from "./approval-fixture";
import { scriptedDecisions } from "./decision-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");
const evaluate = dynamicEvaluate(slackSettings);
after(() => db.$client.end());

type Run = (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;

async function setup(t: TestContext, role = "admin") {
  const workspace = await slackWorkspace(t);
  const { orgId, userId, memberId } = workspace;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  const setRole = (next: string) => db.update(tables.member).set({ role: next }).where(eq(tables.member.id, memberId));
  await setRole(role);
  const previous = globalThis.fetch;
  const external = [{ id: "CACME", name: "acme-partners", is_member: true, is_private: false, is_shared: true, is_ext_shared: true }];
  const privateRooms: { id: string; name: string; is_member: boolean; is_private: boolean; is_channel: boolean; is_shared: boolean }[] = [];
  const random = { id: "CNOTJOINED", name: "random", is_member: false, is_private: false, is_channel: true, is_shared: false };
  const slack = { missingScope: false, joinError: "", many: 0, joins: [] as string[] };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith("/conversations.list")) {
      if (slack.missingScope) return Response.json({ ok: false, error: "missing_scope" });
      return Response.json({ ok: true, channels: [
        { id: "CGENERAL", name: "general", is_member: true, is_private: false, is_channel: true, is_shared: false },
        ...privateRooms,
        ...external,
        random,
        { id: "GSECRET", name: "secret", is_member: false, is_private: true },
        ...Array.from({ length: slack.many }, (_, i) => ({ id: `CMANY${i}`, name: `many-${i}`, is_member: false, is_private: false, is_channel: true, is_shared: false })),
      ], response_metadata: { next_cursor: "" } });
    }
    if (url.pathname.endsWith("/conversations.join")) {
      slack.joins.push(new URLSearchParams(String(init?.body)).get("channel")!);
      if (slack.joinError) return Response.json({ ok: false, error: slack.joinError });
      random.is_member = true;
      return Response.json({ ok: true });
    }
    return previous(input, init);
  });
  const current = memberAuth("waka-web", { orgId, userId, memberId });
  const session = { id: "session", turn: { id: "turn" }, auth: { current, initiator: current } };
  const tools = slackChannelSettingsTools();
  const list = tools.slack_channel_settings.execute as unknown as Run;
  const card = (input: Record<string, unknown>, context: unknown = { session }) => approvalCard(tools.update_slack_channel_settings, input, context);
  /** Show the card, approve it and make the change. */
  const change = async (input: Record<string, unknown>) => {
    const review = card(input);
    await review.approve();
    return review.execute();
  };
  return { ...workspace, session, list, card, change, external, privateRooms, random, slack, setRole };
}

/** The same admin in their linked WhatsApp, Telegram and iMessage direct chats. */
async function otherDirectChats(f: Awaited<ReturnType<typeof setup>>) {
  const { memberId } = f, boundAt = new Date(), number = String(Math.floor(Math.random() * 1e10)).padStart(10, "0");
  Object.assign(process.env, {
    WHATSAPP_PHONE_NUMBER_ID: "100000000000077", WHATSAPP_DISPLAY_NUMBER: "+1 555 000 0077", WHATSAPP_ACCESS_TOKEN: "test",
    WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test",
  });
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId: "551" + number, boundAt, teamNumber: "15550000077" });
  await db.insert(tables.telegramBinding).values({ memberId, telegramUserId: number, boundAt });
  await db.insert(tables.imessageBinding).values({ memberId, handle: "+1" + number, threadId: "linq:" + number, line: "+15550002222", boundAt });
  const chat = (current: ReturnType<typeof memberAuth>) => {
    const ctx = f.makeContext("DADMIN");
    ctx.session.auth.current = ctx.session.auth.initiator = current;
    return ctx;
  };
  return {
    whatsapp: chat(whatsappAuth(f, { waUserId: "551" + number })),
    telegram: chat(memberAuth("waka-telegram", f, { telegramUserId: number, telegramBoundAt: boundAt.toISOString() })),
    imessage: chat(memberAuth("waka-imessage", f, { imessageHandle: "+1" + number, imessageThreadId: "linq:" + number })),
  };
}

test("the approval card shows each setting's change in the admin's language", () => {
  const room = { id: "CACME", name: "acme", isPrivate: false, isExternal: true, policy: DEFAULT_SLACK_CHANNEL_POLICY };
  assert.equal(slackChannelSettingsPrompt(room, { channel: "acme", threadReplyMode: "auto" }, "zh"),
    "修改 Waka 在 #acme 的发送方式？\n发群方式: 先确认 → 直接发送\n这个频道有团队外的人，能看到 Waka 发的内容。");
  assert.equal(slackChannelSettingsPrompt({ ...room, isExternal: false }, { channel: "acme", threadReplyMode: "auto", newPostsMode: "auto" }, "en"),
    "Change how Waka posts in #acme?\nPosting mode: Review first → Post directly");
  assert.equal(slackChannelSettingsPrompt({ ...room, policy: { ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: true, threadReplyMode: "auto" } }, { channel: "acme", newPostsMode: "auto" }, "en"),
    "Change how Waka posts in #acme?\nReplies in threads: Post directly\nNew messages: Review first → Post directly\nPeople outside your team can see what Waka posts here.");
});

test("an admin lists joined channels and changes one after approval", async t => {
  const f = await setup(t);
  const listed = await f.list({}, { session: f.session });
  const channels = listed.externalChannels as { id: string; threadReplyMode: string }[];
  assert.deepEqual(channels.map(c => [c.id, c.threadReplyMode]), [["CACME", "preview"]]);
  assert.deepEqual(listed.otherChannels, [{ id: "CGENERAL", name: "general", defaultModel: null, replyWithoutMention: false }]);
  assert.match(await f.card({ channel: "general", threadReplyMode: "auto" }).denial(), /no people from outside the team, so the setting does not apply/);
  assert.match(await f.card({ channel: "random", threadReplyMode: "auto" }).denial(), /has not joined a Slack channel matching "random"/);

  const input = { channel: "#acme-partners", threadReplyMode: "auto", language: "en" };
  const review = f.card(input);
  await assert.rejects(review.unapproved, /fresh approval/);
  assert.match(await review.approve(), /^Change how Waka posts in #acme-partners\?\nPosting mode: Review first → Post directly\n/);
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId } }), undefined);
  const result = await review.execute();
  assert.deepEqual([result.threadReplyMode, result.newPostsMode], ["auto", "auto"]);
  const saved = await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId, slackChannelId: "CACME" } });
  assert.deepEqual([saved?.threadReplyMode, saved?.newPostsMode, saved?.updatedByUserId], ["auto", "auto", f.userId]);
  await assert.rejects(async () => review.execute(), /fresh approval/);

  // Conflicting reply/post modes are rejected while externalPeopleCanAsk is off.
  assert.match(
    await f.card({ channel: "CACME", newPostsMode: "auto", threadReplyMode: "preview" }).denial(),
    /share one posting mode/,
  );
  const back = await f.change({ channel: "CACME", newPostsMode: "preview", threadReplyMode: "preview" });
  assert.deepEqual([back.threadReplyMode, back.newPostsMode], ["preview", "preview"]);
  const declined = f.card(input);
  assert.equal(await declined.request(), "user-approval");
  await declined.answer("deny");
  await assert.rejects(async () => declined.execute(), /fresh approval/);
});

test("only the requester approves, and a change after the card needs a new approval", async t => {
  const f = await setup(t);
  const input = { channel: "acme-partners", newPostsMode: "auto" };
  const review = f.card(input);
  assert.equal(await review.request(), "user-approval");
  const other = memberAuth("waka-web", { orgId: f.orgId, userId: "someone-else", memberId: "other" });
  assert.equal((await review.answer("approve", other)).status, "rejected");
  await review.approve();
  f.external.push({ ...f.external[0], id: "COTHER" });
  f.external[0].name = "suppliers";
  await assert.rejects(async () => review.execute(), /changed in the meantime/);
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId } }), undefined, "neither the renamed channel nor the one with its old name changed");
  const swapped = f.card({ ...input, channel: "CACME" });
  await swapped.approve();
  await assert.rejects(async () => swapped.execute({ ...input, channel: "COTHER" }), /changed in the meantime/);

  const demoted = f.card({ ...input, channel: "CACME" });
  await demoted.approve();
  await f.setRole("member");
  await assert.rejects(async () => demoted.execute(), /Only team admins/);
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId } }), undefined);
});

test("replies cannot go back to review while outside people may ask Waka in the channel", async t => {
  const f = await setup(t);
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: (await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }))!.slackTeamId,
    slackChannelId: "CACME", allowExternalPrompt: true, threadReplyMode: "auto",
  });
  assert.match(await f.card({ channel: "CACME", threadReplyMode: "preview" }).denial(), /turning off externalPeopleCanAsk/);
  const posts = await f.change({ channel: "CACME", newPostsMode: "auto" });
  assert.deepEqual([posts.threadReplyMode, posts.newPostsMode], ["auto", "auto"]);
});

test("only admins can configure Slack in internal chats, and posting controls require the rollout", async t => {
  const f = await setup(t, "member");
  await assert.rejects(f.list({}, { session: f.session }), /Only team admins/);
  const change = { channel: "general", replyWithoutMention: true };
  assert.match(await f.card(change).denial(), /Only team admins.*Ask an admin/);
  await f.setRole("admin");
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  for (const input of [{ externalChannelsAllowed: false }, { channel: "CACME", externalPeopleCanAsk: true }]) {
    assert.match(await f.card(input, f.makeContext("CGENERAL")).denial(), /not available/);
  }
  assert.equal((await f.change({ teamAccountsInChannels: false })).teamAccountsInChannels, false);
  const modelsOnly = await f.list({}, { session: f.session });
  assert.equal(modelsOnly.externalChannelsAllowed, undefined);
  assert.equal(JSON.stringify(modelsOnly).includes("threadReplyMode"), false);
  assert.match(await f.card({ channel: "CACME", newPostsMode: "auto" }).denial(), /not available for this team/);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const scheduled = { ...f.session.auth.current, attributes: { ...f.session.auth.current.attributes, scheduledOccurrenceId: "run" } };
  await assert.rejects(f.list({}, { session: { ...f.session, auth: { current: scheduled } } }), /verified internal chat/);
  assert.match(await f.card({ channel: "CACME" }).denial(), /replyWithoutMention, externalPeopleCanAsk/);
});

test("approved channel model changes work in internal and external rooms even with posting controls off", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  for (const channel of ["CGENERAL", "CACME"]) {
    const input = { channel, defaultModel: "google/gemini-4-neon", language: "en" };
    const review = f.card(input);
    assert.match(await review.approve(), /Default model: Inherit default → Gemini 4 Neon/);
    assert.equal((await review.execute()).defaultModel, input.defaultModel);
    const other = f.card(input);
    await other.approve();
    await assert.rejects(async () => other.execute({ ...input, defaultModel: null as never }), /changed in the meantime/);
    assert.match(await f.card({ channel, defaultModel: "bad" }).denial(), /available model/);
  }
  process.env.WAKA_BILLING = "1";
  const free = await f.list({}, { session: f.session });
  assert.deepEqual(free.models, [{ id: "anthropic/claude-sonnet-5.6", name: "Claude Sonnet 5.6", tier: "balanced" }]);
  assert.deepEqual(free.otherChannels, [{ id: "CGENERAL", name: "general", defaultModel: null, replyWithoutMention: false }]);
  assert.match(await f.card({ channel: "CGENERAL", defaultModel: "google/gemini-4-neon" }).denial(), /Upgrade to Team/);
});

test("internal channel replies require approval with the cost in every language, even without external permissions", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  process.env.WAKA_MODEL_BASE_URL = "http://127.0.0.1:9";
  const input = { channel: "general", replyWithoutMention: true };
  assert.match(await f.card({ ...input, channel: "CACME" }).denial(), /only available in internal Slack channels/);
  for (const [language, cost] of Object.entries({
    en: /: Off → On\n.*Every new message uses credits, even when Waka decides not to reply.*quick check.*guests/,
    zh: /: 关闭 → 开启\n.*每条新消息都会消耗积分，即使 Waka 最后决定不回复.*快速判断.*访客/,
    "pt-BR": /: Desativado → Ativado\n.*Toda nova mensagem consome créditos, mesmo quando a Waka decide não responder.*verificação rápida.*convidados/,
    de: /: Aus → Ein\n.*Jede neue Nachricht kostet Credits, auch wenn Waka nicht antwortet.*kurze Prüfung.*Gästen/,
  })) assert.match(await f.card({ ...input, language }).approve(), cost);
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId } }), undefined);
  assert.equal((await f.change(input)).replyWithoutMention, true);
  const list = await f.list({}, { session: f.session });
  assert.deepEqual(list.otherChannels, [{ id: "CGENERAL", name: "general", defaultModel: null, replyWithoutMention: true }]);
  assert.doesNotMatch(JSON.stringify(list.externalChannels), /replyWithoutMention/);
  const off = f.card({ ...input, replyWithoutMention: false, language: "en" });
  assert.equal(await off.approve(), "Change settings for #general?\nReply without an @mention: On → Off");
  assert.equal((await off.execute()).replyWithoutMention, false);
});

test("one approved change covers all internal channels, states its scope and cost, and keeps exceptions", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  const saved = async () => [
    (await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }))?.replyWithoutMention,
    (await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId, slackChannelId: "CGENERAL" } }))?.replyWithoutMention,
  ];
  const input = { replyWithoutMentionInAllChannels: true, language: "en" };

  for (const mixed of [{ ...input, channel: "general" }, { ...input, replyWithoutMention: false }, { replyWithoutMention: true }, { ...input, join: true }]) {
    assert.match(await f.card(mixed).denial(), /pass only replyWithoutMentionInAllChannels/);
  }
  // Saved now, "off" would only follow the switch and disappear once the switch is on.
  assert.match(await f.card({ channel: "general", replyWithoutMention: false }).denial(), /change all channels first/);

  const on = f.card(input);
  assert.match(await on.approve(), /^Reply without an @mention in all internal channels: Off → On\nIncludes channels Waka joins later\./);
  assert.deepEqual(await saved(), [false, undefined], "nothing changes before the approved call runs");
  assert.deepEqual(await on.execute(), { ok: true, replyWithoutMentionInAllChannels: true, channelsWithOwnSetting: [] });
  assert.deepEqual(await saved(), [true, undefined]);
  assert.match(await f.card(input).denial(), /already the setting/);

  const except = { channel: "general", replyWithoutMention: false, language: "en" };
  assert.equal((await f.change(except)).replyWithoutMention, false);
  assert.deepEqual(await saved(), [true, false], "a different value is an exception");
  const list = await f.list({}, { session: f.session });
  assert.equal(list.replyWithoutMentionInAllChannels, true);
  assert.deepEqual(list.otherChannels, [{ id: "CGENERAL", name: "general", defaultModel: null, replyWithoutMention: false }]);

  assert.equal((await f.change({ channel: "general", replyWithoutMention: true, language: "en" })).replyWithoutMention, true);
  assert.deepEqual(await saved(), [true, null], "a value equal to the switch follows it");

  const off = f.card({ replyWithoutMentionInAllChannels: false, language: "en" });
  assert.equal(await off.approve(), "Reply without an @mention in all internal channels: On → Off");
  assert.equal((await off.execute()).replyWithoutMentionInAllChannels, false);
  assert.deepEqual(await saved(), [false, null]);
});

test("an admin has Waka join a public channel through the page's service, after a card", async t => {
  const f = await setup(t);
  const events = captureProductEvents(t);
  const input = { channel: "#random", join: true, language: "en" };
  const review = f.card(input);
  await assert.rejects(review.unapproved, /fresh approval/);
  assert.equal(await review.approve(), "Let Waka join this Slack channel?\nChannel: #random\nWaka can read messages there and replies when mentioned.");
  assert.deepEqual(f.slack.joins, []);
  assert.deepEqual(await review.execute(), { ok: true, joined: { id: "CNOTJOINED", name: "random", isExternal: false } });
  assert.deepEqual(f.slack.joins, ["CNOTJOINED"]);
  const sent = await events.next();
  assert.equal(sent.event, "waka_slack_channels_joined");
  const { source, joined_count, failed_count } = ownProperties(sent);
  assert.deepEqual([source, joined_count, failed_count], ["agent", 1, 0]);
  assert.match(await f.card(input).denial(), /already in #random/);

  f.random.is_member = false;
  assert.match(await f.card({ channel: "secret", join: true }).denial(), /No public Slack channel matches "secret".*\/invite @Waka/);
  Object.assign(f.slack, { many: 500 });
  assert.match(await f.card({ channel: "later", join: true }).denial(), /too many public channels to check them all.*\/invite @Waka/);
  Object.assign(f.slack, { many: 0 });
  assert.match(await f.card({ ...input, defaultModel: null }).denial(), /pass only channel and join/);
  const declined = f.card(input);
  assert.equal(await declined.request(), "user-approval");
  await declined.answer("deny");
  await assert.rejects(async () => declined.execute(), /fresh approval/);
  // What the card said about replies no longer holds.
  const stale = f.card(input);
  await stale.approve();
  await db.update(tables.slackConnection).set({ replyWithoutMention: true }).where(eq(tables.slackConnection.organizationId, f.orgId));
  invalidateSlackConnections();
  await assert.rejects(async () => stale.execute(), /changed in the meantime/);
  assert.match(await f.card(input).approve(), /\nReply without an @mention: On\n.*uses credits/);
  f.slack.joinError = "restricted_action";
  const refused = f.card(input);
  await refused.approve();
  await assert.rejects(async () => refused.execute(), /did not let Waka join #random \(restricted_action\)/);
  assert.equal(f.random.is_member, false);
  f.slack.missingScope = true;
  assert.match(await f.card(input).denial(), /reconnect/i);
  f.slack.missingScope = false;

  await f.setRole("member");
  assert.match(await f.card(input).denial(), /Only team admins.*Ask an admin/);
  assert.equal(f.slack.joins.length, 2);
});

test("an external channel's join card warns about people outside the team, in every language", async t => {
  const f = await setup(t);
  f.external[0].is_member = false;
  for (const [language, warning] of Object.entries({
    en: /outside your team/, zh: /团队外的人/, "pt-BR": /fora da sua equipe/, de: /außerhalb Ihres Teams/,
  })) {
    const text = await f.card({ channel: "CACME", join: true, language }).approve();
    assert.ok(text.startsWith(SLACK_CHANNEL_COPY[language as "en"].join + "\n"), language);
    assert.match(text, warning);
  }
});

test("WhatsApp, Telegram and iMessage direct chats offer the same settings, and outside rooms do not", async t => {
  const f = await setup(t);
  const chats = await otherDirectChats(f), names = ["slack_channel_settings", "update_slack_channel_settings"];
  const accepts = (tools: ReturnType<typeof slackChannelSettingsTools>, input: object) =>
    (tools.update_slack_channel_settings.inputSchema as unknown as { safeParse(value: unknown): { success: boolean } }).safeParse(input).success;
  for (const [name, ctx] of Object.entries(chats)) {
    const tools = await evaluate(ctx);
    assert.deepEqual(Object.keys(tools ?? {}), names, name);
    assert.ok((await tools.slack_channel_settings.execute({}, ctx)).otherChannels.length, name);
    const on = name !== "telegram", review = approvalCard(tools.update_slack_channel_settings, { channel: "general", replyWithoutMention: on, language: "en" }, ctx);
    assert.match(await review.approve(), /^Change settings for #general\?/);
    assert.equal((await review.execute()).replyWithoutMention, on, name);
    f.random.is_member = false;
    const join = approvalCard(tools.update_slack_channel_settings, { channel: "random", join: true }, ctx);
    await join.approve();
    assert.equal((await join.execute()).ok, true, name);
  }
  const dm = await evaluate(f.makeContext("DADMIN"));
  assert.deepEqual(Object.keys(dm ?? {}), names);
  assert.deepEqual([dm, await evaluate(chats.whatsapp)].map(tools => accepts(tools, { channel: "random", join: true })), [false, true],
    "in Slack, join_slack_channel does it");

  for (const tool of Object.values(dm) as { availableInSubagents: boolean }[]) assert.equal(tool.availableInSubagents, false);
  f.room.unavailable = true;
  assert.equal(await evaluate(f.makeContext("CGENERAL")), null, "unverified");
  f.room.unavailable = false;
  f.room.external = true;
  assert.equal(await evaluate(f.makeContext("CGENERAL")), null, "external channel");
  const run = f.makeContext("DADMIN");
  run.session.auth.current = memberAuth("waka-web", f, { scheduledOccurrenceId: "run" });
  assert.equal(await evaluate(run), null, "scheduled run");
  await f.setRole("member");
  assert.deepEqual(Object.keys(await evaluate(chats.whatsapp)), names, "role is checked on use");
  run.session.auth.current = memberAuth("waka-web", f, { eventRunId: "event" });
  assert.equal(await evaluate(run), null, "event run");
  await f.setRole("admin");
  await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, f.memberId));
  assert.equal(await evaluate(chats.telegram), null, "a chat that is no longer linked");
});

test("every card fits WhatsApp's limit and gets its buttons in its own language", () => {
  const room = (name: string, isExternal = false, replyWithoutMention: boolean | null = null) =>
    ({ id: name, name, isPrivate: false, isExternal, policy: { ...DEFAULT_SLACK_CHANNEL_POLICY, replyWithoutMention } });
  const exceptions = Array.from({ length: 30 }, (_, i) => room("a".repeat(77) + String(i).padStart(3, "0"), false, false));
  const change = { defaultModel: "google/gemini-4-neon", threadReplyMode: "auto", newPostsMode: "auto" } as const;
  for (const locale of LOCALES) {
    const all = slackReplyAllPrompt(exceptions, true, locale, "waka-whatsapp");
    assert.match(all, /, #a{77}\d{3} \+\d+$/);
    const shown = all.match(/#a/g)!.length;
    assert.equal(Number(all.match(/\+(\d+)$/)![1]) + shown, 30, "the rest is counted");
    assert.match(slackReplyAllPrompt(exceptions, true, locale), / \+10$/);
    for (const name of ["a".repeat(80), "销售", "ação"]) for (const text of [
      all,
      slackChannelSettingsPrompt(room(name, true), { channel: name, ...change, externalPeopleCanAsk: true }, locale),
      slackChannelSettingsPrompt(room(name, true), { channel: name, ...change }, locale),
      slackChannelSettingsPrompt(room(name, true), { channel: name, newPostsMode: "auto" }, locale),
      slackChannelSettingsPrompt(room(name), { channel: name, defaultModel: change.defaultModel, replyWithoutMention: true }, locale),
    ]) {
      assert.ok(text.length <= 1024, `${locale}: ${text.length}`);
      for (const saved of LOCALES) assert.equal(inferApprovalLocale(text, saved), locale, text);
    }
  }
});

test("the card for all channels states the scope, the cost and the exceptions in every language", () => {
  const room = (name: string, replyWithoutMention: boolean | null, isExternal = false) =>
    ({ id: name, name, isPrivate: false, isExternal, policy: { ...DEFAULT_SLACK_CHANNEL_POLICY, replyWithoutMention } });
  const all = [room("partners", false, true), room("finance", false), room("support", true), room("general", null)];
  for (const [locale, on] of Object.entries({
    en: [/internal channels: Off → On/, /channels Waka joins later/, /guests or people outside your company still need an @mention/, /only cost a quick check/, /uses credits, even when Waka doesn't reply/, /own setting: #finance$/],
    zh: [/所有内部频道.*关闭 → 开启/, /以后加入的频道/, /访客或公司外部人员的频道仍然需要 @/, /只需快速判断/, /消耗积分，即使 Waka 没有回复/, /单独设置的频道: #finance$/],
    "pt-BR": [/canais internos: Desativado → Ativado/, /entrar depois/, /convidados ou pessoas de fora da empresa continuam exigindo @menção/, /só uma verificação rápida/, /consome créditos, mesmo quando a Waka não responde/, /própria configuração: #finance$/],
    de: [/internen Kanälen.*Aus → Ein/, /später beitritt/, /Gästen oder Personen außerhalb Ihres Unternehmens brauchen weiterhin eine @Erwähnung/, /nur eine kurze Prüfung/, /kostet Credits, auch wenn Waka nicht antwortet/, /eigener Einstellung: #finance$/],
  })) {
    const card = slackReplyAllPrompt(all, true, locale as "en");
    for (const text of on) assert.match(card, text, locale);
    const off = slackReplyAllPrompt(all, false, locale as "en");
    assert.match(off, /#support$/);
    assert.doesNotMatch(off, /partners|finance|general/, "only channels that keep replying");
  }
});

test("an admin reads and edits Slack from a channel, a group DM, a Slack DM and the web", async t => {
  const f = await setup(t);
  let on = false;
  for (const source of ["CGENERAL", "GDM", "DADMIN", "web"]) {
    const ctx = source === "web" ? { ...f.makeContext("DADMIN"), session: f.session } : f.makeContext(source);
    const tools = await evaluate(ctx);
    const read = () => tools.slack_channel_settings.execute({}, ctx);
    const before = await read();
    assert.equal(before.currentChannelId, source === "CGENERAL" ? source : undefined);
    assert.equal(before.otherChannels[0].replyWithoutMention, on);
    const edit = { replyWithoutMention: !on, language: "en" };
    const card = (input: Record<string, unknown>) => approvalCard(tools.update_slack_channel_settings, input, ctx);
    if (source !== "CGENERAL") assert.match(await card(edit).denial(), /one channel/);
    const review = card(source === "CGENERAL" ? edit : { ...edit, channel: "general" });
    assert.match(await review.approve(), /#general/);
    assert.equal((await read()).otherChannels[0].replyWithoutMention, on);
    on = !on;
    assert.equal((await review.execute()).replyWithoutMention, on);
    assert.equal((await read()).otherChannels[0].replyWithoutMention, on);
  }
});

test("shared lists, exception cards and results hide other private channels, including private Slack Connect", async t => {
  const f = await setup(t);
  for (const [id, name] of [["CPRIVATE", "planning"], ["CHIDDEN", "quiet"]]) {
    f.privateRooms.push({ id, name, is_member: true, is_private: true, is_channel: true, is_shared: false });
  }
  f.external[0].is_private = true;
  const here = f.makeContext("CPRIVATE"), group = f.makeContext("GDM");
  const listed = await f.list({}, here);
  assert.equal(listed.omittedPrivateChannels, 2);
  assert.match(JSON.stringify(listed), /planning/);
  assert.doesNotMatch(JSON.stringify(listed), /quiet|CHIDDEN|acme-partners|CACME/);
  assert.equal((await f.list({}, group)).omittedPrivateChannels, 3);
  assert.match(JSON.stringify(await f.list({}, f.makeContext("DADMIN"))), /quiet/);
  const named = f.card({ channel: "#acme-partners", externalPeopleCanAsk: true }, here);
  assert.match(await named.approve(), /#acme-partners/);
  assert.doesNotMatch(await f.card({ channel: "CACME", externalPeopleCanAsk: true }, here).denial(), /acme-partners/);
  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackTeamId: here.channel.metadata.teamId,
    slackChannelId: "CHIDDEN", replyWithoutMention: false });
  const all = f.card({ replyWithoutMentionInAllChannels: true, language: "en" }, here);
  assert.match(await all.approve(), /own setting: 1$/);
  assert.doesNotMatch(JSON.stringify(await all.execute()), /quiet|CHIDDEN/);
  await f.setRole("member");
  const tools = await evaluate(here);
  for (const channel of ["quiet", "missing"]) {
    await assert.rejects(tools.slack_channel_settings.execute({ channel }, here), /Only team admins/);
    assert.match(await f.card({ channel, replyWithoutMention: true }, here).denial(), /Only team admins/);
  }
  await assert.rejects(named.execute, /Only team admins/);
});

test("outside questions force direct thread replies, with a localized warning only when enabling", async t => {
  const f = await setup(t);
  const ctx = f.makeContext("CGENERAL");
  const change = (on: boolean, language: string) => f.card({ channel: "acme-partners", externalPeopleCanAsk: on, language }, ctx);
  const read = async () => ((await f.list({ channel: "CACME" }, ctx)).externalChannels as Record<string, unknown>[])[0];
  assert.match(await f.card({ externalPeopleCanAsk: true }, ctx).denial(), /no people from outside/);
  for (const [language, warning] of Object.entries({
    en: /outside your team.*credits.*tools.*external channels.*publicly.*without review/,
    zh: /团队外.*积分.*工具.*不经审核.*公开/,
    "pt-BR": /fora da equipe.*créditos.*ferramentas.*canais externos.*sem revisão/,
    de: /außerhalb Ihres Teams.*Team-Guthaben.*externe Kanäle.*Tools.*ohne Prüfung/,
  })) {
    const card = change(true, language);
    const prompt = await card.approve();
    assert.match(prompt, /#acme-partners/);
    assert.match(prompt, warning);
    assert.equal((await read()).externalPeopleCanAsk, false);
    const result = await card.execute();
    assert.deepEqual([result.externalPeopleCanAsk, result.threadReplyMode, result.newPostsMode], [true, "auto", "preview"]);
    assert.equal((await read()).externalPeopleCanAsk, true);
    const off = change(false, language);
    assert.doesNotMatch(await off.approve(), warning);
    assert.equal((await off.execute()).externalPeopleCanAsk, false);
  }
  const stale = change(true, "en");
  await stale.approve();
  await f.change({ channel: "CACME", newPostsMode: "auto" });
  await assert.rejects(stale.execute, /fresh approval/);
  assert.equal((await read()).externalPeopleCanAsk, false);
  await f.change({ channel: "CACME", externalPeopleCanAsk: true, threadReplyMode: "preview" });
  assert.equal((await read()).threadReplyMode, "auto");
  await f.change({ channel: "CACME", externalPeopleCanAsk: false, threadReplyMode: "preview" });
  assert.equal((await read()).threadReplyMode, "preview");
});

test("workspace switches are independent, localized, approval-bound and recorded by the page services", async t => {
  const f = await setup(t), events = captureProductEvents(t);
  const ctx = f.makeContext("GDM");
  const scope = { en: "every external channel", zh: "所有外部频道", "pt-BR": "todos os canais externos", de: "allen externen Kanälen" };
  for (const key of ["externalChannelsAllowed", "teamAccountsInChannels"] as const) {
    const card = (on: boolean, language = "en") => f.card({ [key]: on, language }, ctx);
    for (const extra of [{ channel: "general" }, { replyWithoutMention: true }, { replyWithoutMentionInAllChannels: false }]) {
      assert.match(await f.card({ [key]: false, ...extra }, ctx).denial(), /pass only/);
    }
    for (const enabled of [false, true]) {
      for (const locale of LOCALES) {
        const review = card(enabled, locale);
        assert.equal(await review.request(), "user-approval");
        const text = review.prompt();
        assert.equal(inferApprovalLocale(text, locale === "en" ? "zh" : "en"), locale);
        if (key === "externalChannelsAllowed") assert.equal(text.split("\n").slice(2).join(" ").includes(scope[locale]), enabled);
        else assert.ok(text.includes(DICTIONARY[locale].slackTeamAccounts));
      }
      const review = card(enabled);
      await review.approve();
      assert.equal((await f.list({}, ctx))[key], !enabled);
      assert.equal((await review.execute())[key], enabled);
      assert.equal((await f.list({}, ctx))[key], enabled);
      const event = ownProperties(await events.next());
      assert.deepEqual([event.source, event.policy_kind, event.enabled], ["agent", key === "externalChannelsAllowed" ? "workspace_external" : "team_accounts", enabled]);
    }
  }
  assert.match(await f.card({ externalChannelsAllowed: false, teamAccountsInChannels: false }).denial(), /pass only/);
  const review = f.card({ externalChannelsAllowed: false }, ctx);
  await review.approve();
  await assert.rejects(() => review.execute({ teamAccountsInChannels: false }), /fresh approval/);
  assert.equal((await f.list({}, ctx)).teamAccountsInChannels, true);
});

test("a paused workspace keeps channel permissions inactive and a changed switch invalidates the card", async t => {
  const f = await setup(t);
  const input = { channel: "acme-partners", externalPeopleCanAsk: true, language: "en" };
  const stale = f.card(input);
  await stale.approve();
  await f.change({ externalChannelsAllowed: false });
  await assert.rejects(stale.execute, /fresh approval/);
  const enable = f.card(input);
  assert.match(await enable.approve(), /All external channels are paused/);
  const saved = await enable.execute();
  assert.deepEqual([saved.externalChannelsAllowed, saved.externalPeopleCanAsk], [false, true]);
  await f.change({ externalChannelsAllowed: true });
  const read = await f.list({}, f.makeContext("CGENERAL"));
  assert.equal(read.externalChannelsAllowed, true);
  assert.equal((read.externalChannels as Record<string, unknown>[])[0].externalPeopleCanAsk, true);
  const disable = f.card({ ...input, externalPeopleCanAsk: false });
  await disable.approve();
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  await assert.rejects(disable.execute, /not available/);
  const hidden = await f.list({}, f.makeContext("CGENERAL"));
  assert.doesNotMatch(JSON.stringify(hidden), /externalPeopleCanAsk|externalChannelsAllowed|threadReplyMode/);
});

test("changing the internal default in a channel identifies its own exception", async t => {
  const f = await setup(t), ctx = f.makeContext("CGENERAL");
  const input = { replyWithoutMentionInAllChannels: true, language: "en" };
  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackTeamId: ctx.channel.metadata.teamId,
    slackChannelId: "CGENERAL", replyWithoutMention: false });
  const review = f.card(input, ctx);
  assert.match(await review.approve(), /own setting: #general/);
  assert.match(String((await review.execute()).note), /keeps its own setting \(off\)/);
  assert.match(await f.card(input, ctx).denial(), /keeps its own setting \(off\)/);
});

test("what the Slack page saves at once is saved when asked for, and what the page confirms shows a card", async t => {
  const f = await setup(t);
  const { say, model, states } = scriptedDecisions(t, f.userId);
  say("Have Waka reply without a mention in #general");
  await contextStorage.run(new ContextContainer(), async () => {
    const turn = { session: { ...f.session, id: randomUUID(), turn: { id: "turn", sequence: 0 } }, abortSignal: AbortSignal.timeout(60_000) };
    const card = (input: Record<string, unknown>) => f.card(input, turn);
    const reply = { channel: "general", replyWithoutMention: true };
    const first = card(reply);
    await assert.rejects(first.unapproved, /fresh approval/, "nothing runs before it was reviewed");
    assert.equal(await first.request(), "approved");
    assert.match(states[0]!, /Action: change_slack_settings\n[^]*#general[^]*only when someone mentions it[^]*also when nobody mentions it/);
    assert.equal((await first.unapproved()).replyWithoutMention, true);
    await assert.rejects(first.unapproved, /fresh approval/, "a decision is used once");
    for (const input of [{ channel: "random", join: true }, { teamAccountsInChannels: false }]) {
      const change = card(input);
      assert.equal(await change.request(), "approved", JSON.stringify(input));
      assert.equal((await change.unapproved()).ok, true);
    }

    const here = f.makeContext("CGENERAL");
    const inRoom = f.card({ defaultModel: null, replyWithoutMention: false }, { ...turn, session: { ...turn.session, auth: here.session.auth } });
    assert.equal(await inRoom.request(), "approved");
    assert.match(states.at(-1)!, /this channel, #general/, "a request often says only this channel");

    const asked = states.length;
    const confirmed = [
      { replyWithoutMentionInAllChannels: true }, { channel: "acme-partners", externalPeopleCanAsk: true },
      { channel: "acme-partners", threadReplyMode: "auto" }, { channel: "acme-partners", newPostsMode: "auto", defaultModel: null },
      // External channels get their accounts back too.
      { teamAccountsInChannels: true },
    ];
    for (const input of confirmed) {
      const change = card(input);
      assert.equal(await change.request(), "user-approval", JSON.stringify(input));
      await assert.rejects(change.unapproved, /fresh approval/);
    }
    await f.change({ externalChannelsAllowed: false });
    assert.equal(await card({ externalChannelsAllowed: true }).request(), "user-approval");
    assert.equal(states.length, asked, "code decides these without the model");

    await f.change(confirmed[2]!);
    const close = card({ channel: "acme-partners", threadReplyMode: "preview" });
    assert.equal(await close.request(), "approved", "giving outsiders less is saved at once on the page too");
    assert.equal((await close.unapproved()).threadReplyMode, "preview");
    model.asked = 0.3;
    assert.equal(await card({ channel: "general", replyWithoutMention: false }).request(), "user-approval");
  });
});

test("workspace default external prompting switch requires approval to turn on, preserves exceptions, and reflects in read tool", async t => {
  const f = await setup(t);
  const ctx = f.makeContext("CACME");
  const initial = await f.list({}, ctx);
  assert.equal(initial.externalPeopleCanAskInAllExternalChannels, false);

  // Explicit per-channel OFF exception while turning workspace default ON.
  const enableDefault = f.card({ externalPeopleCanAskInAllExternalChannels: true, language: "en" }, ctx);
  assert.equal(await enableDefault.request(), "user-approval");
  const cardText = await enableDefault.approve();
  assert.match(cardText, /Allow external people to ask by default: Off → On/);
  assert.match(cardText, /team's credits/);
  const enabledRes = await enableDefault.execute();
  assert.equal(enabledRes.externalPeopleCanAskInAllExternalChannels, true);

  // External channel without override now reports externalPeopleCanAsk=true and threadReplyMode=auto, newPostsMode=preview.
  const afterOn = await f.list({}, ctx);
  assert.equal(afterOn.externalPeopleCanAskInAllExternalChannels, true);
  assert.deepEqual(
    (afterOn.externalChannels as Record<string, unknown>[]).map(c => [c.id, c.externalPeopleCanAsk, c.threadReplyMode, c.newPostsMode]),
    [["CACME", true, "auto", "preview"]],
  );

  // Admin creates a per-channel OFF exception on #acme-partners.
  const blockOne = await f.change({ channel: "acme-partners", externalPeopleCanAsk: false });
  assert.equal(blockOne.externalPeopleCanAsk, false);

  // Re-sending the same workspace default reports unchanged and notes #acme-partners keeps its own setting.
  assert.match(
    await f.card({ externalPeopleCanAskInAllExternalChannels: true, language: "en" }, ctx).denial(),
    /keeps its own setting \(off\)/,
  );

  // Turning workspace default OFF works cleanly (narrowing access) and lists no conflicting exceptions since #acme-partners is already off.
  const offRes = await f.change({ externalPeopleCanAskInAllExternalChannels: false, language: "en" });
  assert.equal(offRes.externalPeopleCanAskInAllExternalChannels, false);
});
