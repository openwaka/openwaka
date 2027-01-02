import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, ensureChat, tables, webConversationThreadId, webThreadId } from "@waka/db";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { getReminderDetailForOrg, getReminderRoomForOrg, runReminderNowForOrg } from "../../lib/api/reminders-api";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { reminderTools } from "../tools/reminders";
import slackChannels from "../tools/slack_channels";
import slackChannelHistory from "../tools/slack_channel_history";
import slackPost from "../tools/slack_post";
import { goalWakeIssuerPrefix } from "./goal-auth";
import { reasonCopy } from "./connector-approval-copy";
import { scriptedDecisions } from "./decision-fixture";
import { dispatchDueReminders } from "./scheduled-run";
import { slackDeliveryTarget, slackThreadTarget } from "./slack-auth";
import { handleSlackReviewAction, SLACK_EXT_REVIEW_POST_ACTION_ID as post } from "./slack-external-review";
import { placeholderEmail } from "./slack-member";
import { slackWorkspace } from "./slack-room-fixture";
import { readWakaSlackPost } from "./slack-thread-cache";
import { slackWebhookContext } from "./slack-webhook";
import { memberAuth } from "./whatsapp-auth";
import { sandboxSpace } from "./workspace";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
after(() => db.$client.end());

const names: Record<string, string> = {
  CROOM: "sales", COTHER: "other", CPRIVATE: "private-a", GHIDDEN: "private-b", CSHARED: "partners",
  CLEFT: "left", COLD: "archived", CGUEST: "guest", CERROR: "unavailable", GDM: "group-dm",
};
const threadTs = "1797783817.447589";
const link = (channel: string) => `https://team.slack.com/archives/${channel}/p1797783817447589`;

async function setup(t: TestContext, source = "CROOM", external = false) {
  const workspace = await slackWorkspace(t);
  const { orgId, makeContext } = workspace;
  const ctx = makeContext(source);
  const team = ctx.channel.metadata.teamId;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  const connection = await slackConnectionForTeam(team, true);
  assert.ok(connection);
  if (external) {
    const current = memberAuth("waka-slack", { orgId, userId: null, memberId: null }, {
      slackThreadId: source + ":123.456", slackUserId: "UPARTNER", slackTeamId: team, slackExternalSender: "true",
    });
    ctx.session.auth.current = ctx.session.auth.initiator = current;
  }
  const allowed = new Set(["CPRIVATE", "CSHARED", "CGUEST"]);
  /** Private channels. */
  const restricted = new Set(["CPRIVATE", "GHIDDEN", "CERROR"]);
  const calls: { op: string; fields: Record<string, string> }[] = [];
  const told: string[] = [];
  /** Channels about which Slack answers with this error. */
  const unreadable: Record<string, string> = {};
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1)!;
    if (op === "pressed") {
      told.push(JSON.parse(String(init?.body)).text);
      return new Response("ok");
    }
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push({ op, fields });
    const id = fields.channel;
    const ok = (data: object) => Response.json({ ok: true, ...data });
    if (op === "conversations.list") return fields.cursor
      ? ok({ channels: Object.entries(names).map(([id, name]) => ({
        id, name, is_member: id !== "CLEFT", is_channel: id.startsWith("C"), is_private: restricted.has(id), is_shared: id === "CSHARED", is_ext_shared: id === "CSHARED", is_mpim: id === "GDM",
      })) })
      : ok({ channels: [], response_metadata: { next_cursor: "next" } });
    if (op === "conversations.info" && unreadable[id]) return Response.json({ ok: false, error: unreadable[id] });
    if (op === "conversations.info" && !id.startsWith("D")) return ok({ channel: {
      id, name: names[id], is_channel: true, is_member: !!names[id] && id !== "CLEFT", is_archived: id === "COLD",
      is_shared: id === "CSHARED", is_private: restricted.has(id), is_mpim: id === "GDM",
    } });
    if (op === "conversations.members") {
      if (id === "CERROR") throw new Error("temporarily unavailable");
      return ok({ members: ["UBOT", ...(allowed.has(id) ? ["USENDER"] : []), ...(id === "CGUEST" ? ["UGUEST"] : [])] });
    }
    if (op === "users.list") return ok({ members: [
      { id: "USENDER", team_id: team, is_restricted: false, profile: { display_name: "Sam Member" } },
      { id: "UGUEST", team_id: team, is_restricted: true },
      { id: "U00000001", team_id: team, is_restricted: false, profile: { display_name: "Maya Lin" } },
    ] });
    if (op === "conversations.history") return ok({ messages: [{ ts: threadTs, user: "USENDER", text: "Latest channel update" }] });
    if (op === "chat.getPermalink") return ok({ permalink: link(id) });
    if (op.startsWith("chat.")) return ok({ channel: id === "USENDER" ? "DPREVIEW" : id,
      ts: fields.ts ?? Math.floor(Date.now() / 1000) + "." + String(calls.length).padStart(6, "0") });
    return previous(input, init);
  });
  const all = (op = "chat.postMessage") => calls.filter(call => call.op === op).map(call => call.fields);
  const tools = () => dynamicEvaluate(slackPost)(ctx);
  const send = async (channel?: string, text = "Digest", threadTs?: string) => {
    const tool = (await tools()).post_to_slack_channel;
    return slackWebhookContext.run({ connection }, () => tool.execute({ channel, text, threadTs }, { ...ctx, callId: randomUUID() }));
  };
  /** The tool's own approval card in the conversation the post was asked for in. */
  const proposal = async (input: { text: string; channel?: string; threadTs?: string }) => {
    const tool = (await tools()).post_to_slack_channel;
    const context = new ContextContainer();
    const callId = randomUUID();
    const run = <T>(fn: () => T): T => contextStorage.run(context, () => slackWebhookContext.run({ connection }, fn));
    return {
      request: () => run(() => tool.approval.request({ session: ctx.session, callId, toolInput: input })),
      prompt: () => run(() => tool.approval.prompt({ callId, input })) as string,
      execute: (approved = true, extra = {}) => run(() => tool.execute({ ...input, ...extra }, { ...ctx, callId, approval: approved ? {} : undefined })),
    };
  };
  const policy = (mode: "auto" | "preview") => db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId, slackTeamId: team, slackChannelId: "CSHARED",
    threadReplyMode: "auto", newPostsMode: mode, allowExternalPrompt: true,
  });
  const approve = async () => {
    const card = all("chat.update").findLast(call => call.blocks.includes('"actions"'))!;
    const { value } = JSON.parse(card.blocks).at(-1).elements[0];
    await slackWebhookContext.run({ connection }, () => handleSlackReviewAction(value, post, "USENDER", team, "https://hooks.slack.com/actions/T1/1/pressed"));
  };
  return { ...workspace, connection, ctx, send, tools, all, allowed, restricted, policy, approve, told, proposal, unreadable };
}

test("a new channel post renders Slack tables and becomes a followed root", async t => {
  const f = await setup(t);
  const events = captureProductEvents(t);
  const result = await f.send("", "Sales\n\n| Market | Revenue |\n| --- | --- |\n| Europe | $30 |\n\nhttps://example.com");
  assert.equal(result.status, "posted");
  const [message] = f.all();
  assert.equal(message.channel, "CROOM");
  assert.equal(message.thread_ts, undefined);
  assert.match(message.blocks, /"type":"table"/);
  assert.match(message.blocks, /https:\/\/example.com/);
  assert.ok(await readWakaSlackPost(f.connection.id, "CROOM", result.ts));
  assert.equal(result.url, link("CROOM"));
  const sent = await events.next();
  assert.equal(sent.event, "waka_reply_delivery_finished");
  assert.equal(sent.properties.outcome, "sent");
  assert.equal(sent.properties.part_count, 1);
  assert.doesNotMatch(JSON.stringify(sent), /CROOM|sales|revenue|example\.com/i);
  assert.equal((await f.send("GHIDDEN")).error, "not_in_channel");
  await events.none();
});

test("DM requests use joined channels, bounded name lookup and verified private membership", async t => {
  const f = await setup(t, "DDM");
  for (const channel of ["#Other", "other", "<#COTHER|other>", "<#COTHER>", "COTHER", "#private-a"]) {
    assert.equal((await f.send(channel)).status, "posted");
  }
  assert.deepEqual(f.all().map(m => m.channel), [...Array(5).fill("COTHER"), "CPRIVATE"]);
  assert.equal(f.all()[0].markdown_text, "Digest\n\n_From Member via Setall_");
  assert.equal(f.all("conversations.list")[1].cursor, "next");
  assert.equal(f.all("conversations.list")[0].types, "public_channel,private_channel");
  for (const channel of [undefined, "DNO", "<#DNO|direct>"]) assert.equal((await f.send(channel)).error, "channel_required");
  for (const channel of ["#private-b", "GHIDDEN", "#left", "CLEFT", "CERROR", "missing"]) {
    assert.equal((await f.send(channel)).error, "not_in_channel");
  }
  assert.equal((await f.send("COLD")).error, "channel_archived");
  assert.equal(f.all().length, 6);
  Object.assign(f.ctx.session.auth.current.attributes, { scheduledOccurrenceId: "occurrence" });
  assert.equal(await f.tools(), null);
});

test("channel posts and thread replies resolve workspace names after leaving the DM and preserve attribution", async t => {
  const f = await setup(t, "DDM");
  const text = "@Maya Lin <@U0123ALEX> <@W01234SAM|Sam> @U0123RORY quoted “@Alex” @twitter_handle alex@example.com";
  assert.equal((await f.send("#other", text)).status, "posted");
  const [message] = f.all();
  assert.equal(message.thread_ts, undefined);
  assert.equal(message.markdown_text,
    "<@U00000001> <@U0123ALEX> <@W01234SAM|Sam> <@U0123RORY> quoted “@Alex” @twitter_handle alex@example.com\n\n_From Member via Setall_");
  assert.equal((await f.send("COTHER", "@maya lin", threadTs)).status, "posted");
  assert.equal(f.all()[1].markdown_text, "<@U00000001>\n\n_From Member via Setall_");
  assert.equal(f.all("users.list").length, 1);
});

test("DM requests post attributed replies and follow the destination root, not the child", async t => {
  const f = await setup(t, "DDM");
  const events = captureProductEvents(t);
  const result = await f.send("#other", "<@U0123ALEX> Confirmed.", threadTs);
  assert.equal(result.status, "posted");
  assert.equal(result.threadTs, threadTs);
  assert.equal(await readWakaSlackPost(f.connection.id, "COTHER", threadTs), result.ts);
  assert.equal(await readWakaSlackPost(f.connection.id, "COTHER", result.ts), null);
  const sent = await events.next();
  assert.equal(sent.event, "waka_reply_delivery_finished");
  assert.equal(sent.properties.outcome, "sent");
  assert.doesNotMatch(JSON.stringify(sent), /COTHER|U0123ALEX|Confirmed|1797783817|From Member/);
  await f.send("#other", "已确认。", threadTs);
  assert.deepEqual(f.all().map(m => [m.channel, m.thread_ts, m.markdown_text]), [
    ["COTHER", threadTs, "<@U0123ALEX> Confirmed.\n\n_From Member via Setall_"],
    ["COTHER", threadTs, "已确认。\n\n_由 Member 通过 Setall 发送_"],
  ]);
});

test("only a different thread in the same channel needs attribution, exactly once", async t => {
  const f = await setup(t);
  assert.ok(!("threadTs" in await f.send()));
  await f.send("#sales", "Here", "123.456");
  await f.send(undefined, "There", threadTs);
  await f.send("CROOM", "There\n\n_From Member via Setall_  ", link("CROOM"));
  assert.deepEqual(f.all().map(m => [m.thread_ts, m.markdown_text]), [
    [undefined, "Digest"], ["123.456", "Here"],
    [threadTs, "There\n\n_From Member via Setall_"], [threadTs, "There\n\n_From Member via Setall_"],
  ]);
});

for (const [length, mention] of [
  [11_995, "<@U0123ALEX>"], [11_982, "<@U0123ALEX|Alex Kim>"],
] as const) test(`long replies keep ${mention} intact in the target thread with one footer`, async t => {
  const f = await setup(t);
  const prefix = "a".repeat(length);
  assert.equal((await f.send("COTHER", prefix + mention, threadTs)).status, "posted");
  assert.deepEqual(f.all().map(m => m.thread_ts), [threadTs, threadTs]);
  assert.equal(f.all()[1].markdown_text, mention + "\n\n_From Member via Setall_");
  assert.equal(f.all()[0].markdown_text, prefix);
});

test("channel attribution uses the member locale and a safe name when available", async t => {
  const f = await setup(t);
  for (const [locale, name, expected] of [
    ["pt-BR", "<Ana\tSilva>\n", "42\n\n_De Ana Silva via Setall_"],
    ["de", "A".repeat(101), "42\n\n_Von " + "A".repeat(100) + " über Setall_"],
    ["en", " <>\r\n ", "42"],
  ] as const) {
    await db.update(tables.user).set({ name, locale }).where(eq(tables.user.id, f.userId));
    assert.equal((await f.send("COTHER", "42", threadTs)).status, "posted");
    assert.equal(f.all().at(-1)?.markdown_text, expected);
  }
});

test("Slack permalinks supply the channel and prefer a reply's thread root over its message timestamp", async t => {
  const f = await setup(t, "DDM");
  const schema = (await f.tools()).post_to_slack_channel.inputSchema;
  assert.ok(schema instanceof z.ZodType);
  assert.deepEqual(schema.parse({ text: "One", threadTs: " " + link("COTHER") + " " }), { text: "One", threadTs: link("COTHER") });
  for (const invalid of [" ", "1".repeat(501)]) assert.equal(schema.safeParse({ text: "One", threadTs: invalid }).success, false);
  const root = await f.send(undefined, "One", link("COTHER"));
  assert.equal(root.channel, "#other");
  assert.equal(root.threadTs, threadTs);
  const reply = await f.send("#other", "Two", "https://slack.com/archives/COTHER/p1797783820000001/?thread_ts=" + threadTs + "&cid=COTHER");
  assert.equal(reply.threadTs, threadTs);
  assert.deepEqual(f.all().map(m => [m.channel, m.thread_ts]), [["COTHER", threadTs], ["COTHER", threadTs]]);
});

test("invalid, mismatched or inaccessible thread targets never post or queue a preview", async t => {
  const f = await setup(t, "DDM");
  const url = link("COTHER");
  for (const value of ["abc", "123", "1.2.3", url.replace("https:", "http:"), url.replace("team.slack.com", "evil.example"),
    url.replace("slack.com", "slack.com.example"), url.replace("https://", "https:"), url.replace("archives", "messages"), url + "/extra",
    url.slice(0, -7), url + "00000", url + "?thread_ts=bad"]) {
    assert.deepEqual(await f.send("#other", "Draft", value), {
      ok: false, error: "invalid_thread_ts", message: "Specify a valid Slack thread timestamp or Slack message link.",
    });
  }
  assert.deepEqual(await f.send("#sales", "Draft", url), {
    ok: false, error: "thread_channel_mismatch", message: "The Slack link belongs to a different channel than the requested channel.",
  });
  for (const [channel, error] of [["D123", "channel_required"], ["GDM", "channel_required"], ["COLD", "channel_archived"],
    ["CLEFT", "not_in_channel"], ["GHIDDEN", "not_in_channel"], ["CERROR", "not_in_channel"]]) {
    assert.equal((await f.send(undefined, "Draft", link(channel))).error, error);
  }
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, f.connection.id));
  assert.equal((await f.send(undefined, "Draft", link("CSHARED"))).error, "slack_external_paused");
  assert.deepEqual(f.all(), []);
});

for (const channel of ["CSHARED", "CGUEST"]) test(`a targeted ${channel} reply previews and rechecks the exact destination`, async t => {
  const f = await setup(t, "DDM");
  if (channel === "CSHARED") await f.policy("preview");
  else {
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
    process.env.WAKA_FLAG_SLACK_EXTERNAL_UX = "off";
  }
  const result = await f.send(undefined, "Draft", link(channel));
  assert.equal(result.status, "pending_review");
  assert.equal(result.threadTs, threadTs);
  // Activity links to the preview itself, in the sender's own chat.
  assert.deepEqual(f.all("chat.getPermalink").filter(call => call.channel !== "DPREVIEW"), [{ channel, message_ts: threadTs }]);
  const [dm] = f.all();
  assert.equal(dm.channel, "USENDER");
  assert.equal(dm.thread_ts, undefined);
  assert.ok(dm.text.includes(`<${link(channel)}|this thread>`));
  const blocks = JSON.parse(f.all("chat.update")[0].blocks);
  assert.equal(blocks[0].text, "Draft\n\n_From Member via Setall_");
  assert.equal(blocks.at(-1).elements[0].text.text, "Post to #" + names[channel]);
  f.allowed.delete(channel);
  await f.approve();
  assert.equal(f.all().length, 1);
  assert.deepEqual(f.told.splice(0), [`Nothing was posted. You aren't in <#${channel}>. Join it, then press the button again.`]);
  assert.equal(await readWakaSlackPost(f.connection.id, channel, threadTs), null);
  f.allowed.add(channel);
  await f.approve();
  await f.approve();
  assert.equal(f.all().length, 2);
  const message = f.all()[1];
  assert.equal(message.channel, channel);
  assert.equal(message.thread_ts, threadTs);
  assert.equal(message.markdown_text, blocks[0].text);
  assert.ok(await readWakaSlackPost(f.connection.id, channel, threadTs));
});

test("member posts use new-post review even when replies go directly, and approval omits thread_ts", async t => {
  const f = await setup(t);
  await f.policy("preview");
  assert.equal((await f.send("#partners", "@Maya Lin and @Sam Member")).status, "pending_review");
  assert.match(f.all()[0].blocks, /@Maya Lin and @Sam Member/);
  assert.equal(f.all("users.list").length, 0);
  assert.equal(f.all()[0].channel, "USENDER");
  assert.match(f.all()[0].text, /new post in <#CSHARED>/);
  assert.equal(f.all("chat.getPermalink").filter(call => call.channel !== "DPREVIEW").length, 0);
  await f.approve();
  assert.equal(f.all()[1].channel, "CSHARED");
  assert.match(f.all()[1].markdown_text, /^@Maya Lin and <@USENDER>/);
  assert.equal(f.all()[1].thread_ts, undefined);
  assert.equal((await f.send("CGUEST", "@Sam Member")).status, "pending_review");
  f.allowed.delete("CGUEST");
  await f.approve();
  assert.equal(f.all().length, 3);
  f.allowed.add("CGUEST");
  await f.approve();
  assert.match(f.all()[3].markdown_text, /^@Sam Member/, "guest rooms never resolve mentions even after approval");
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, f.connection.id));
  assert.equal((await f.send("CSHARED")).error, "slack_external_paused");
});

for (const [source, channel, warning] of [
  ["CROOM", "CSHARED", "People outside your team can read it."], ["DDM", "CGUEST", "Guests or people I couldn't verify may read it."],
] as const) test(`a post from ${source} to ${channel} is approved and confirmed where it was asked`, async t => {
  const f = await setup(t, source);
  await f.policy("preview");
  const post = await f.proposal({ text: "**Digest** for @Maya Lin", channel: "#" + names[channel] });
  assert.equal(await post.request(), "user-approval");
  assert.deepEqual(f.all(), [], "no preview goes to the DM");
  assert.equal(post.prompt().split("\n")[0], `Post this in #${names[channel]}?`);
  assert.ok(post.prompt().includes(warning));
  assert.ok(post.prompt().endsWith("\n**Digest** for @Maya Lin\n\n_From Member via Setall_"));
  assert.equal((await post.execute(true, { text: "Changed" })).error, "destination_changed");
  f.allowed.delete(channel);
  assert.equal((await post.execute()).error, "not_in_channel", "membership is checked again after the approval");
  assert.deepEqual(f.all(), []);
  f.allowed.add(channel);
  const result = await post.execute();
  assert.equal(result.status, "posted");
  assert.equal(result.url, link(channel));
  const [message] = f.all();
  assert.equal(message.channel, channel);
  assert.equal(message.markdown_text, "**Digest** for @Maya Lin\n\n_From Member via Setall_");
});

test("the card and the answer in a thread leave the name of a private channel to Slack", async t => {
  const f = await setup(t);
  f.restricted.add("CGUEST");
  const post = await f.proposal({ text: "Digest", channel: "CGUEST" });
  assert.equal(await post.request(), "user-approval");
  assert.equal(post.prompt().split("\n")[0], "Post this in <#CGUEST>?");
  assert.doesNotMatch(post.prompt(), /#guest/);
  assert.equal((await post.execute()).channel, "<#CGUEST>");
  assert.equal((await f.send("CPRIVATE")).channel, "<#CPRIVATE>");
  assert.equal((await f.send("COTHER")).channel, "#other");
});

test("the card in the thread links the target thread, names who can stop the questions and offers the full text", async t => {
  const f = await setup(t);
  await f.policy("preview");
  const long = await f.proposal({ text: "x".repeat(4_000), threadTs: link("CSHARED") });
  assert.equal(await long.request(), "user-approval");
  assert.match(long.prompt(), /^Post this as a thread reply in #partners\?\n/);
  assert.ok(long.prompt().includes(`[Open the thread](${link("CSHARED")})`));
  assert.ok(long.prompt().endsWith("…\nOnly the beginning is shown."));
  assert.doesNotMatch(long.prompt(), /without asking/, "the team has no admin to name");
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await long.request();
  assert.match(long.prompt(), /To post there without asking, tell Setall or change it in Chat apps → Slack\./);
});

test("a draft for a private channel that Setall was removed from says to invite it back", async t => {
  const f = await setup(t);
  assert.equal((await f.send("CGUEST")).status, "pending_review");
  const sent = f.all().length;
  f.unreadable.CGUEST = "channel_not_found";
  await f.approve();
  assert.deepEqual(f.told.splice(0), ["Nothing was posted. Setall isn't in <#CGUEST>. Invite <@UBOT> there, then press the button again."]);
  assert.equal((await f.send("CGUEST")).error, "not_in_channel");
  for (const error of ["ratelimited", "internal_error", "missing_scope"]) {
    f.unreadable.CGUEST = error;
    await f.approve();
    assert.deepEqual(f.told.splice(0), ["Nothing was posted. Slack didn't confirm who can see this channel. Wait a minute, then press the button again."], error);
  }
  assert.equal(f.all().length, sent);
  delete f.unreadable.CGUEST;
  await f.approve();
  assert.equal(f.all().length, sent + 1);
});

for (const mode of ["preview", "auto"] as const) test(`Slack Connect refuses a post with another channel's link before ${mode} delivery`, async t => {
  const f = await setup(t);
  await f.policy(mode);
  const channel = "CSHARED";
  const text = `Confirmed [details](${link(channel)}) [guide](https://example.test/guide)`;
  const blocked = await f.proposal({ channel, text: text + ` [#sales](${link("CROOM")})` });
  assert.equal(await blocked.request(), "not-applicable");
  const refusal = await blocked.execute(false);
  assert.equal(refusal.error, "cross_channel_link");
  assert.match(refusal.message, /other Slack channels/);
  assert.deepEqual(f.all(), []);

  const allowed = await f.proposal({ channel, text });
  assert.equal(await allowed.request(), mode === "preview" ? "user-approval" : "not-applicable");
  assert.equal((await allowed.execute(mode === "preview")).status, "posted");
  assert.equal(f.all().length, 1);
  assert.ok(f.all()[0].markdown_text.startsWith(text));
});

test("a post that needs no review or is refused shows no card", async t => {
  const f = await setup(t);
  await f.policy("auto");
  for (const channel of ["#other", "CPRIVATE", "CSHARED", "GHIDDEN"]) {
    assert.equal(await (await f.proposal({ text: "Digest", channel })).request(), "not-applicable", channel);
  }
});

test("a post asked for in front of outsiders is reviewed in the DM, and only the requester is told in the thread", async t => {
  const shared = await setup(t, "CSHARED");
  await shared.policy("preview");
  const post = await shared.proposal({ text: "Confidential digest", channel: "CGUEST" });
  assert.equal(await post.request(), "not-applicable");
  assert.equal((await post.execute(false)).status, "pending_review");
  assert.deepEqual(shared.all().map(m => m.channel), ["USENDER"]);
  const [hint, ...more] = shared.all("chat.postEphemeral");
  assert.deepEqual([more.length, hint.channel, hint.thread_ts, hint.user], [0, "CSHARED", "123.456", "USENDER"]);
  assert.ok(hint.text.includes("posted in <#CGUEST> only after you approve it") && hint.text.includes(`<${link("DPREVIEW")}|Review it>`));
  assert.doesNotMatch(hint.text, /Confidential/);
});

test("a workspace member in a shared channel uses the current new-post policy on every call", async t => {
  const f = await setup(t, "CSHARED");
  await f.policy("preview");
  assert.equal((await f.send()).status, "pending_review");
  await db.update(tables.slackChannelPolicy).set({ newPostsMode: "auto" }).where(eq(tables.slackChannelPolicy.organizationId, f.orgId));
  assert.equal((await f.send(undefined, "@Maya Lin and @Sam Member")).status, "posted");
  assert.deepEqual(f.all().map(m => [m.channel, m.thread_ts]), [["USENDER", undefined], ["CSHARED", undefined]]);
  assert.equal(f.all()[1].markdown_text, "@Maya Lin and <@USENDER>");
  const directoryCallsAfterShared = f.all("users.list").length;
  assert.equal(directoryCallsAfterShared, 1);
  assert.equal((await f.send("COTHER", "@Maya Lin")).status, "posted");
  assert.match(f.all()[2].markdown_text, /^@Maya Lin/);
  assert.equal(f.all("users.list").length, directoryCallsAfterShared);
});

test("external participants can post only to this enabled automatic channel", async t => {
  const f = await setup(t, "CSHARED", true);
  assert.equal(await f.tools(), null);
  await f.policy("auto");
  f.ctx.turn.id = randomUUID();
  assert.equal((await f.send("#partners", "@Maya Lin and @Sam Member")).status, "posted");
  assert.equal(f.all()[0].markdown_text, "@Maya Lin and <@USENDER>");
  assert.equal(f.all("users.list").length, 1);
  assert.equal((await f.send("COTHER")).error, "current_channel_only");
  assert.equal((await f.send("#other")).error, "current_channel_only");
  assert.equal((await f.send(undefined, "Reply", link("COTHER"))).error, "current_channel_only");
  assert.equal((await f.send("#partners", "Reply", link("COTHER"))).error, "current_channel_only");
  assert.equal((await f.send(undefined, "Reply", link("CSHARED"))).status, "posted");
  assert.equal(f.all()[1].thread_ts, threadTs);
  assert.equal(f.all()[1].markdown_text, "Reply");
  assert.equal(f.all("conversations.list").length, 0);
  const tools = await f.tools();
  await db.update(tables.slackChannelPolicy).set({ newPostsMode: "preview" }).where(eq(tables.slackChannelPolicy.organizationId, f.orgId));
  assert.equal((await tools.post_to_slack_channel.execute({ text: "Changed" }, f.ctx)).ok, false);
  assert.equal(f.all().length, 2);
  assert.equal(await dynamicEvaluate(slackPost)({ ...f.ctx, turn: { id: randomUUID() } }), null);
});

test("thread destinations stay pinned and a channel run survives Eve assigning a new thread timestamp", () => {
  for (const channelId of ["C0123ABC", "G0123ABC", "D0123ABC"]) {
    assert.deepEqual(slackThreadTarget(channelId), { channelId });
    const attrs = { threadId: channelId, scheduledOccurrenceId: "occ" };
    for (const threadTs of [null, "", "123.45"]) assert.equal(slackDeliveryTarget(attrs, { channelId, threadTs })?.id, channelId);
    assert.equal(slackDeliveryTarget(attrs, { channelId: "COTHER" }), undefined);
  }
  for (const id of ["U0123ABC", "CABC:", "CABC:1", "GABC:1.2:3", ""]) assert.throws(() => slackThreadTarget(id));
  assert.deepEqual(slackThreadTarget("DDM:12.34"), { channelId: "DDM", threadTs: "12.34" });
  assert.equal(slackDeliveryTarget({ slackThreadId: "CABC:1.2" }, { channelId: "CABC", threadTs: "1.3" }), undefined);
});

type Workspace = Awaited<ReturnType<typeof setup>>;

function schedule(f: Workspace, slackChannel?: string) {
  return proposal(f, "schedule_task", { ...(slackChannel && { slackChannel }), title: "Digest", instruction: "Report sales", kind: "interval", everyMinutes: 60 });
}

function move(f: Workspace, id: string, slackChannel: string) {
  return proposal(f, "update_scheduled_task", { id, slackChannel });
}

async function proposal(f: Workspace, name: "schedule_task" | "update_scheduled_task", input: object) {
  const tools = await reminderTools(f.ctx as never);
  assert.ok(tools);
  const context = new ContextContainer();
  const callId = randomUUID();
  const tool = tools[name];
  const approval = tool.approval as unknown as { request(args: unknown): Promise<unknown>; prompt(args: unknown): string };
  const execute = tool.execute as unknown as (input: unknown, ctx: unknown) => Promise<{ task: { id: string }; note?: string }>;
  const run = <T>(fn: () => T): T => contextStorage.run(context, fn);
  return {
    request: (extra = {}) => run(() => approval.request({ ...f.ctx, callId, toolInput: { ...input, ...extra } })),
    prompt: () => run(() => approval.prompt({ callId, input })),
    execute: (approved = true, extra = {}) => run(() => execute({ ...input, ...extra }, { ...f.ctx, callId, approval: approved ? {} : undefined })),
  };
}

for (const mode of ["preview", "auto"] as const) test(`a shared Slack thread identifies the room and ${mode} delivery`, async t => {
  const f = await setup(t, "CSHARED");
  await f.policy(mode);
  const task = await proposal(f, "schedule_task", { kind: "weekly", weekdays: [1], time: "09:00", title: "Digest", instruction: "Report sales." });
  assert.equal(await task.request(), "user-approval");
  assert.match(task.prompt(), /First run: .*09:00.*UTC.*\nDestination: Slack · #partners \(original thread\)/);
  assert.equal(task.prompt().includes("Slack DM for review"), mode === "preview");
  const { task: saved } = await task.execute();
  const owner = { organizationId: f.orgId, userId: f.userId };
  // The run page refreshes this every few seconds, so it must not ask Slack for the room each time.
  assert.ok(!("room" in (await getReminderDetailForOrg(owner, saved.id))!));
  const detail = await getReminderRoomForOrg(owner, saved.id);
  assert.deepEqual(detail?.room, { name: "#partners", thread: true, current: false, preview: mode === "preview" });
  const post = await schedule(f, "current");
  assert.equal(await post.request(), "user-approval");
  assert.equal(post.prompt().includes("Slack DM for review"), mode === "preview");
});

for (const [source, destination, id, name] of [
  ["CROOM", "current", "CROOM", "sales"], ["DDM", "#other", "COTHER", "other"], ["CSHARED", "current", "CSHARED", "partners"],
]) test(`channel schedule from ${source} to ${destination} requires consent and dispatches an isolated team run`, async t => {
  const external = source === "CSHARED";
  const f = await setup(t, source, external);
  if (external) await f.policy("auto");
  if (source === "CROOM") {
    // A Slack-only member has no verified email. Dispatch verifies the workspace and the live Slack profile.
    await db.update(tables.user).set({ email: placeholderEmail(f.connection.slackTeamId, "USENDER"), emailVerified: false })
      .where(eq(tables.user.id, f.userId));
  }
  const task = await schedule(f, destination);
  assert.match(JSON.stringify(await task.request({ visibility: "personal" })), /Personal tasks require/);
  assert.equal(await task.request(), "user-approval");
  assert.ok(task.prompt().includes("#" + name + " (new top-level channel post)"));
  await assert.rejects(task.execute(false), /approval/);
  const { task: { id: reminderId } } = await task.execute();
  const row = await db.query.reminder.findFirst({ where: { id: reminderId }, with: { chat: true } });
  assert.equal(row?.chat?.channelId, id);
  assert.equal(row?.chat?.chatType, "group");
  assert.equal(row?.chat?.threadRootId, external ? f.connection.id : f.memberId);
  assert.equal(row?.visibility, "org");
  assert.equal(row?.contextMode, "task");
  const jobs: string[] = [];
  await dispatchDueReminders(async job => { jobs.push(job.target.threadId); }, row!.nextRunAt!, { reminderIds: [reminderId] });
  assert.deepEqual(jobs, [id]);
  if (external) assert.match(JSON.stringify(await (await schedule(f, "#other")).request()), /only in this channel/);
});

test("new Slack DM reminders keep the destination but run separately by default", async t => {
  const f = await setup(t, "DDM");
  const task = await schedule(f);
  await task.request();
  const { task: { id } } = await task.execute();
  const row = await db.query.reminder.findFirst({ where: { id }, with: { chat: true } });
  assert.equal(row?.visibility, "personal");
  assert.equal(row?.contextMode, "task");
  assert.match(row?.chat?.channelId ?? "", /^DDM:/);
});

test("only a Slack session can propose changing a Slack task channel", async t => {
  const f = await setup(t, "DDM");
  const task = await schedule(f, "#other");
  assert.match(JSON.stringify(await task.request({ visibility: "personal" })), /Personal tasks require/);
  assert.match(JSON.stringify(await task.request({ contextMode: "conversation" })), /"denied"/);
  assert.equal(await task.request(), "user-approval");
  const lookups = f.all("conversations.list").length;
  const { task: { id } } = await task.execute();
  assert.equal(f.all("conversations.list").length, lookups);
  const tools = await reminderTools(f.ctx as never);
  const schema = tools?.update_scheduled_task.inputSchema;
  assert.ok(schema instanceof z.ZodType);
  assert.ok(schema.safeParse({ id, slackChannel: "#sales" }).success);
  for (const invalid of [{ chatId: "another" }, { slackChannel: "  " }, { slackChannel: "a".repeat(121) }]) {
    assert.equal(schema.safeParse({ id, ...invalid }).success, false);
  }
  const current = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  f.ctx.session.auth.current = f.ctx.session.auth.initiator = current;
  const web = (await reminderTools(f.ctx as never))?.update_scheduled_task.inputSchema;
  assert.ok(web instanceof z.ZodType);
  assert.equal(web.safeParse({ id, slackChannel: "#sales" }).success, false);
});

test("scheduling checks private membership at proposal and execution, and refuses paused external rooms", async t => {
  const f = await setup(t);
  assert.match(JSON.stringify(await (await schedule(f, "#private-b")).request()), /must also belong/);
  const allowed = await schedule(f, "#private-a");
  assert.equal(await allowed.request(), "user-approval");
  f.allowed.delete("CPRIVATE");
  await assert.rejects(allowed.execute(), /must also belong/);
  f.allowed.add("CPRIVATE");
  const { task: { id } } = await allowed.execute();
  f.allowed.delete("CPRIVATE");
  const saved = await db.query.reminder.findFirst({ where: { id } });
  let delivered = false;
  await dispatchDueReminders(async () => { delivered = true; }, saved!.nextRunAt!, { reminderIds: [id] });
  assert.equal(delivered, false);
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, f.connection.id));
  assert.match(JSON.stringify(await (await schedule(f, "#partners")).request()), /paused/);
});

async function threadTask(f: Workspace) {
  const task = await schedule(f);
  assert.equal(await task.request(), f.ctx.channel.metadata.channelId === "CSHARED" ? "user-approval" : "not-applicable");
  const { task: { id } } = await task.execute();
  const read = () => db.query.reminder.findFirst({ where: { id }, with: { chat: true } });
  const original = await read();
  assert.ok(original && original.chat?.channelId.includes(":"));
  return { id, original, read, prompt: task.prompt() };
}

test("internal Slack posts and moves use the pinned channel, while Slack Connect always asks even with automatic posts", async t => {
  const f = await setup(t);
  const { say, states, logs, model } = scriptedDecisions(t, f.userId);
  say("Post the hourly digest here, then move it to #other");
  const task = await schedule(f, "current");
  assert.equal(await task.request(), "approved");
  assert.match(states[0], /Reaches: this internal Slack channel \(#sales\)/);
  const { task: { id } } = await task.execute(false);
  const target = async () => (await db.query.reminder.findFirst({ where: { id }, with: { chat: true } }))?.chat?.channelId;
  assert.equal(await target(), "CROOM");
  model.asked = 0;
  for (const ask of [await schedule(f, "#other"), await move(f, id, "#other")]) {
    assert.equal(await ask.request(), "user-approval");
    assert.ok(ask.prompt().endsWith(reasonCopy.unrequested.en));
    await assert.rejects(ask.execute(false), /approval/);
  }
  model.asked = 1;
  const change = await move(f, id, "#other");
  assert.equal(await change.request(), "approved");
  assert.match(states.at(-1)!, /Reaches: internal Slack channel #other/);
  await assert.rejects(change.execute(false, { slackChannel: "#sales" }), /destination changed/);
  await change.execute(false);
  assert.equal(await target(), "COTHER");
  const other = await schedule(f, "#other");
  assert.equal(await other.request(), "approved");
  await other.execute(false);
  await f.policy("auto");
  for (const external of [await schedule(f, "#partners"), await move(f, id, "#partners")]) {
    assert.equal(await external.request(), "user-approval");
    await assert.rejects(external.execute(false), /approval/);
  }
  const connected = await schedule(f, "#partners");
  assert.equal(await connected.request(), "user-approval");
  const external = await connected.execute();
  const edit = await proposal(f, "update_scheduled_task", { id: external.task.id, instruction: "Report orders." });
  assert.equal(await edit.request(), "user-approval");
  await assert.rejects(edit.execute(false), /approval/);
  Object.assign(f.ctx.session.auth, { steeredBy: [f.ctx.session.auth.current] });
  assert.equal(await (await schedule(f, "current")).request(), "user-approval");
  assert.equal(logs.length, 5);
});

test("a late move skips the elapsed slot in the new channel", async t => {
  const f = await setup(t);
  const { id, original, read, prompt } = await threadTask(f);
  assert.match(prompt, /Destination: Slack · #sales \(this thread\)/);
  const moveTask = await move(f, id, "#other");
  assert.equal(await moveTask.request(), "user-approval");
  const slot = original.nextRunAt!.getTime();
  t.mock.timers.enable({ apis: ["Date"], now: slot + 60_000 });
  const moved = await moveTask.execute();
  assert.match(moved.note ?? "", /first run moved to .*UTC/);
  assert.equal((await read())?.nextRunAt?.getTime(), slot + 3_600_000);
});

test("a schedule change in a shared chat never names a private channel the task posts to", async t => {
  const f = await setup(t);
  const card = async (channel: string, source: string) => {
    const task = await schedule(f, channel);
    assert.equal(await task.request(), "user-approval");
    const { task: { id } } = await task.execute();
    const update = await proposal({ ...f, ctx: f.makeContext(source) }, "update_scheduled_task", { id, schedule: { kind: "interval", everyMinutes: 120 } });
    assert.equal(await update.request(), "user-approval");
    return update.prompt().match(/^Destination: (.*)$/m)?.[1];
  };
  f.allowed.add("GDM");
  const post = "(new top-level channel post)";
  for (const [channel, source, shown] of [
    ["#private-a", "CROOM", "Slack · channel " + post], ["#private-a", "GDM", "Slack · channel " + post],
    ["#private-a", "CPRIVATE", "Slack · #private-a " + post], ["#private-a", "DDM", "Slack · #private-a " + post],
    ["#other", "CROOM", "Slack · #other " + post],
  ]) assert.equal(await card(channel, source), shown, channel + " from " + source);
  const room = await schedule({ ...f, ctx: f.makeContext("GDM") });
  assert.equal(await room.request(), "not-applicable");
  assert.match(room.prompt(), /Destination: Slack · group chat \(this thread\)/);
});

for (const [source, requested, destination] of [
  ["CROOM", "current", "CROOM"], ["CROOM", "#other", "COTHER"], ["CROOM", "<#CPRIVATE|private-a>", "CPRIVATE"],
  ["CSHARED", "current", "CSHARED"],
]) test(`move an existing ${source} thread task to ${requested} with one approval and keep its owner`, async t => {
  const external = source === "CSHARED";
  const f = await setup(t, source, external);
  if (external) await f.policy("auto");
  const { id, original, read } = await threadTask(f);
  const update = await move(f, id, requested);
  await assert.rejects(update.execute(), /approval/);
  assert.equal(await update.request(), "user-approval");
  assert.ok(update.prompt().includes("New destination: Slack · #" + names[destination] + " (new top-level channel post)"));
  assert.match(update.prompt(), /Next run: .*\d\d:\d\d.*UTC/);
  const lookups = f.all("conversations.list").length;
  await assert.rejects(update.execute(false), /approval/);
  await assert.rejects(update.execute(true, { slackChannel: "#changed" }), /changed|current channel/);
  assert.equal((await read())?.chatId, original.chatId);
  const events = captureProductEvents(t);
  const result = await update.execute();
  assert.equal(result.task.id, id);
  assert.equal(f.all("conversations.list").length, lookups, "never resolve a channel name again after approval");
  const changed = await events.next();
  assert.equal(changed.event, "waka_scheduled_task_changed");
  assert.equal(changed.properties.change_group, "audience");
  const saved = await read();
  assert.equal(saved?.chat?.channelId, destination);
  assert.equal(saved?.chat?.threadRootId, external ? f.connection.id : f.memberId);
  assert.equal(saved?.chat?.chatType, "group");
  assert.equal(saved?.scheduleVersion, original.scheduleVersion);
  assert.deepEqual(saved?.nextRunAt, original.nextRunAt);
  const jobs: string[] = [];
  await dispatchDueReminders(async job => { jobs.push(job.target.threadId); }, saved!.nextRunAt!, { reminderIds: [id] });
  assert.deepEqual(jobs, [destination]);
});

test("channel moves enforce eligibility, live membership and pauses before and after approval", async t => {
  const f = await setup(t);
  const { id, original, read } = await threadTask(f);
  for (const target of ["DSELF", "<#DOTHER|other>", "GHIDDEN", "COLD", "CLEFT", "CGUEST", "CERROR"]) {
    assert.match(JSON.stringify(await (await move(f, id, target)).request()), /"denied"/);
  }
  const active = await move(f, id, "#private-a");
  assert.match(JSON.stringify(await active.request({ visibility: "personal" })), /"denied"/);
  assert.equal(await active.request(), "user-approval");
  f.allowed.delete("CPRIVATE");
  await assert.rejects(active.execute(), /must also belong/);
  const shared = await move(f, id, "#partners");
  assert.equal(await shared.request(), "user-approval");
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.id, f.connection.id));
  await assert.rejects(shared.execute(), /paused/);
  assert.match(JSON.stringify(await shared.request()), /paused/);
  assert.equal((await read())?.chatId, original.chatId);
  const admin = await move(f, id, "#other");
  assert.equal(await admin.request(), "user-approval");
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const owner = randomUUID();
  await db.insert(tables.user).values({ id: owner, name: "Creator", email: owner + "@example.test" });
  t.after(async () => { await db.delete(tables.user).where(eq(tables.user.id, owner)); });
  await db.update(tables.reminder).set({ createdByUserId: owner }).where(eq(tables.reminder.id, id));
  await assert.rejects(admin.execute(), /creator/);
  assert.match(JSON.stringify(await admin.request()), /creator/);
  assert.equal((await read())?.chatId, original.chatId);
});

test("a task cannot move while a run its creator asked for waits to start, so the result goes where the card said", async t => {
  const f = await setup(t);
  const { id, original, read } = await threadTask(f);
  const away = await move(f, id, "#other");
  assert.equal(await away.request(), "user-approval");
  // The run is requested while the card for the move is open.
  assert.ok((await runReminderNowForOrg({ organizationId: f.orgId, userId: f.userId }, id)).ok);
  await assert.rejects(away.execute(), { message: "A run of this task is about to start in its current chat. Move the task after it has started." });
  assert.equal((await read())?.chatId, original.chatId);
  // Other changes do not redirect it.
  const rename = await proposal(f, "update_scheduled_task", { id, title: "Sales digest" });
  assert.equal((await rename.execute()).task.id, id);
  const jobs: string[] = [];
  const tick = (at: Date) => dispatchDueReminders(async job => { jobs.push(job.target.threadId); }, at, { reminderIds: [id] });
  await tick(new Date());
  assert.deepEqual(jobs, [original.chat!.channelId]);
  const later = await move(f, id, "#other");
  assert.equal(await later.request(), "user-approval");
  await later.execute();
  await tick(original.nextRunAt!);
  assert.deepEqual(jobs, [original.chat!.channelId, "COTHER"]);
});

test("neither a personal task nor a task on another platform can move to a Slack channel", async t => {
  const f = await setup(t, "DDM");
  const { id, original } = await threadTask(f);
  assert.equal(original.visibility, "personal");
  const update = await move(f, id, "#other");
  assert.match(JSON.stringify(await update.request({ visibility: "org" })), /existing Slack team task/);
  await db.update(tables.reminder).set({ visibility: "org", contextMode: "task", chatId: null }).where(eq(tables.reminder.id, id));
  assert.match(JSON.stringify(await update.request()), /existing Slack team task/);
});

test("external team task moves are current-only and recheck automatic posting", async t => {
  const f = await setup(t, "CSHARED", true);
  await f.policy("auto");
  const { id, original, read } = await threadTask(f);
  for (const requested of ["#other", "#partners", "CSHARED"]) {
    assert.match(JSON.stringify(await (await move(f, id, requested)).request()), /current channel/);
  }
  const allowed = await move(f, id, "current");
  assert.equal(await allowed.request(), "user-approval");
  await db.update(tables.slackChannelPolicy).set({ newPostsMode: "preview" }).where(eq(tables.slackChannelPolicy.organizationId, f.orgId));
  await assert.rejects(allowed.execute(), /unavailable|automatic/);
  assert.equal((await read())?.chatId, original.chatId);
});

test("web chat and web goal wakes expose built-in Slack list, history and post tools gated by verified Slack membership", async t => {
  const f = await setup(t);
  f.allowed.add("CROOM");
  const { orgId, userId, memberId } = f;
  const thread = webConversationThreadId(memberId, "goal-" + randomUUID());
  const makeWebCtx = (extra: Record<string, unknown> = {}, issuer?: string) => {
    const auth = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: thread, ...extra });
    if (issuer) auth.issuer = issuer;
    return {
      ...f.ctx,
      callId: "call-" + randomUUID(),
      session: { id: randomUUID(), turn: { id: randomUUID() }, auth: { current: auth, initiator: auth } },
    };
  };
  const evalTools = async (ctx: ReturnType<typeof makeWebCtx>) => {
    const [ch, hist, po] = await Promise.all([
      dynamicEvaluate(slackChannels)(ctx),
      dynamicEvaluate(slackChannelHistory)(ctx),
      dynamicEvaluate(slackPost)(ctx),
    ]);
    return { ...ch, ...hist, ...po } as Record<string, {
      execute(input: unknown, ctx: unknown): Promise<Record<string, unknown>>;
      approval?: { request(arg: unknown): Promise<unknown>; prompt(arg: unknown): string };
    }>;
  };

  // Only reads in public channels can skip the requester’s membership check.
  const webCtx = makeWebCtx();
  const webTools = await evalTools(webCtx);
  assert.deepEqual(Object.keys(webTools).sort(), ["list_slack_channels", "post_to_slack_channel", "read_slack_channel_file", "read_slack_channel_history"]);
  const listed = await webTools.list_slack_channels.execute({}, webCtx) as { channels: { name: string }[] };
  const listedNames = listed.channels.map(c => c.name);
  assert.ok(listedNames.includes("sales") && listedNames.includes("private-a") && listedNames.includes("partners"));
  assert.ok(!listedNames.includes("private-b"), "private channel caller does not belong to is hidden");
  assert.ok(listedNames.includes("other"), "public channel outside the requester’s memberships");
  assert.ok(!listedNames.includes("left"), "channel Setall has not joined is hidden");

  for (const channel of ["#left", "CLEFT", "#nonexistent", "GHIDDEN"]) {
    const read = await webTools.read_slack_channel_history.execute({ channel }, webCtx);
    const send = await webTools.post_to_slack_channel.execute({ channel, text: "Nope" }, webCtx);
    for (const result of [read, send]) assert.equal(result.error, "not_in_channel", channel);
    const file = await webTools.read_slack_channel_file.execute({ channel, fileId: "F0123ABC" }, webCtx);
    assert.equal(file.error, "not_in_channel", channel);
  }
  assert.equal(f.all("chat.postMessage").length, 0);
  assert.equal(f.all("conversations.history").length, 0);
  assert.equal(f.all("users.conversations").length, 0);
  for (const channel of ["#other", "COTHER"]) {
    assert.match(String((await webTools.read_slack_channel_history.execute({ channel }, webCtx)).context), /Latest channel update/);
    assert.equal((await webTools.post_to_slack_channel.execute({ channel, text: "Nope" }, webCtx)).error, "not_in_channel");
  }
  assert.equal(f.all("chat.postMessage").length, 0);
  assert.equal((await webTools.post_to_slack_channel.execute({ channel: "#sales", text: "Hi" }, webCtx)).status, "posted");
  f.allowed.delete("CROOM");
  assert.equal((await webTools.post_to_slack_channel.execute({ channel: "#sales", text: "Hi" }, webCtx)).error, "not_in_channel", "leaving the channel ends access");
  f.allowed.add("CROOM");

  // Omitting channel fails cleanly from web.
  assert.equal((await webTools.read_slack_channel_history.execute({}, webCtx)).error, "channel_required");
  assert.equal((await webTools.post_to_slack_channel.execute({ text: "Hi" }, webCtx)).error, "channel_required");

  // Reading history from a private channel the caller belongs to succeeds from 1:1 web chat.
  const history = await webTools.read_slack_channel_history.execute({ channel: "#private-a" }, webCtx) as { error?: string; context?: string; count?: number };
  assert.equal(history.error, undefined);
  assert.equal(history.count, 1);
  assert.match(history.context ?? "", /Latest channel update/);

  // Posting directly to an internal channel where caller belongs succeeds with threadTs and attribution.
  const posted = await webTools.post_to_slack_channel.execute({ channel: "#private-a", threadTs, text: "Ping <@U00000001>" }, webCtx);
  assert.equal(posted.ok, true);
  assert.equal(posted.status, "posted");
  const lastPost = f.all("chat.postMessage").at(-1)!;
  assert.equal(lastPost.channel, "CPRIVATE");
  assert.equal(lastPost.thread_ts, threadTs);
  assert.match(lastPost.markdown_text, /<@U00000001>/);

  // Refuses private channel where caller is not a member.
  assert.equal((await webTools.post_to_slack_channel.execute({ channel: "GHIDDEN", text: "Nope" }, webCtx)).error, "not_in_channel");

  // External channel in preview mode requires in-chat approval card first.
  await contextStorage.run(new ContextContainer(), async () => {
    const decision = await webTools.post_to_slack_channel.approval!.request({
      toolInput: { channel: "#partners", threadTs, text: "External update" },
      session: webCtx.session,
      callId: webCtx.callId,
    });
    assert.equal(decision, "user-approval");
    assert.match(webTools.post_to_slack_channel.approval!.prompt({ callId: webCtx.callId }), /#partners|<#CSHARED>/);
  });

  // The introduction has the same tools as the first message but none of them run.
  const introCtx = makeWebCtx({ webIntroduction: "true" });
  const introTools = await evalTools(introCtx);
  assert.deepEqual(Object.keys(introTools).sort(), Object.keys(webTools).sort());
  const sent = f.all("chat.postMessage").length;
  await assert.rejects(introTools.list_slack_channels.execute({}, introCtx), /verified internal chat/);
  assert.equal((await introTools.read_slack_channel_history.execute({ channel: "#sales" }, introCtx)).error, "not_allowed");
  assert.equal((await introTools.read_slack_channel_file.execute({ channel: "#sales", fileId: "F0123ABC" }, introCtx)).error, "not_allowed");
  assert.equal((await introTools.post_to_slack_channel.execute({ channel: "#sales", text: "Hi" }, introCtx)).error, "not_allowed");
  assert.equal(f.all("chat.postMessage").length, sent);

  // 2. Shared web goal (webAudience set): hides private/shared Slack channels from discovery and isolates reads.
  const sharedWebCtx = makeWebCtx({ webAudience: "team" });
  const sharedTools = await evalTools(sharedWebCtx);
  const sharedListed = await sharedTools.list_slack_channels.execute({}, sharedWebCtx) as { channels: { name: string }[] };
  assert.ok(sharedListed.channels.some(c => c.name === "sales"));
  assert.ok(!sharedListed.channels.some(c => c.name === "private-a" || c.name === "partners"));
  for (const channel of ["CPRIVATE", "CSHARED"]) {
    assert.equal((await sharedTools.read_slack_channel_history.execute({ channel }, sharedWebCtx)).error, "private_channel_isolation");
    assert.equal((await sharedTools.read_slack_channel_file.execute({ channel, fileId: "F0123ABC" }, sharedWebCtx)).error, "private_channel_isolation");
  }
  assert.equal(f.all("files.info").length, 0);

  // 3. Web goal wakes (timer or slack_channel event trigger) backed by a real active goal.
  const goalChat = await ensureChat({ organizationId: orgId, platform: "web", channelId: thread, threadRootId: memberId, chatType: "p2p" });
  const [goalRow] = await db.insert(tables.reminder).values({
    organizationId: orgId, createdByUserId: userId, chatId: goalChat.id, title: "Slack triage", instruction: "Watch #private-a and reply.",
    kind: "once", localStart: new Date(), timeZone: "UTC", status: "active", visibility: "personal", contextMode: "conversation", capMicros: BigInt(1_000_000),
  }).returning();
  const turnId = randomUUID(), segmentId = randomUUID();
  await db.insert(tables.message).values([
    { id: turnId, organizationId: orgId, chatId: goalChat.id, role: "user", parts: [], turnId, createdByUserId: userId },
    { id: segmentId, organizationId: orgId, chatId: goalChat.id, role: "assistant", parts: [], turnId, status: "unknown" },
  ]);
  const [occRow] = await db.insert(tables.reminderOccurrence).values({
    reminderId: goalRow!.id, scheduledAt: new Date(), status: "executed", messageId: turnId,
  }).returning();
  const occ = occRow!.id;
  const baseGoalAttrs = {
    goalId: goalRow!.id, threadId: thread, scheduledContextMode: "conversation",
    scheduledSegmentId: segmentId, scheduledOccurrenceId: occ, scheduledTurnId: turnId, scheduledChatId: goalChat.id,
  };
  const prefix = goalWakeIssuerPrefix({ orgId, memberId, webThreadId: thread })!;
  const goalCtx = makeWebCtx({ ...baseGoalAttrs, goalReportsPrivately: "true" }, prefix + occ);
  const goalTools = await evalTools(goalCtx);
  assert.deepEqual(Object.keys(goalTools).sort(), ["list_slack_channels", "post_to_slack_channel", "read_slack_channel_file", "read_slack_channel_history"]);
  const eventGoalCtx = makeWebCtx({ ...baseGoalAttrs, goalReportsPrivately: "true", eventRunId: randomUUID() }, prefix + occ);
  const eventGoalTools = await evalTools(eventGoalCtx);
  assert.deepEqual(Object.keys(eventGoalTools).sort(), ["list_slack_channels", "post_to_slack_channel", "read_slack_channel_file", "read_slack_channel_history"]);
  const goalListed = await eventGoalTools.list_slack_channels.execute({}, eventGoalCtx) as { channels: { name: string }[] };
  assert.ok(goalListed.channels.some(c => c.name === "private-a"));
  assert.ok(goalListed.channels.some(c => c.name === "other"));
  assert.match(String((await goalTools.read_slack_channel_history.execute({ channel: "#other" }, goalCtx)).context), /Latest channel update/);
  assert.equal((await eventGoalTools.post_to_slack_channel.execute({ channel: "#other", text: "Nope" }, eventGoalCtx)).error, "not_in_channel");
  const goalReply = await eventGoalTools.post_to_slack_channel.execute({ channel: "CPRIVATE", threadTs, text: "<@USENDER> New customer alert" }, eventGoalCtx);
  assert.equal(goalReply.ok, true);
  assert.equal(goalReply.status, "posted");

  // 3b. A web goal without goalReportsPrivately (e.g. reporting to a Teams room) isolates private/shared Slack channels
  // without changing its global workspace sandboxSpace from "user".
  const nonPrivateGoalCtx = makeWebCtx(baseGoalAttrs, prefix + occ);
  assert.equal((await sandboxSpace(nonPrivateGoalCtx.session.auth)).kind, "user");
  const nonPrivateTools = await evalTools(nonPrivateGoalCtx);
  const nonPrivateListed = await nonPrivateTools.list_slack_channels.execute({}, nonPrivateGoalCtx) as { channels: { name: string }[] };
  assert.ok(nonPrivateListed.channels.some(c => c.name === "sales"));
  assert.ok(!nonPrivateListed.channels.some(c => c.name === "private-a" || c.name === "partners"));
  assert.equal((await nonPrivateTools.read_slack_channel_history.execute({ channel: "CPRIVATE" }, nonPrivateGoalCtx)).error, "private_channel_isolation");

  // 3c. Pausing the goal mid-wake blocks listing, reading and posting immediately.
  const postsBeforePause = f.all("chat.postMessage").length;
  await db.update(tables.reminder).set({ status: "paused" }).where(eq(tables.reminder.id, goalRow!.id));
  await assert.rejects(eventGoalTools.list_slack_channels.execute({}, eventGoalCtx), /no longer active/);
  assert.equal((await eventGoalTools.read_slack_channel_history.execute({ channel: "#sales" }, eventGoalCtx)).error, "not_allowed");
  assert.equal((await eventGoalTools.post_to_slack_channel.execute({ channel: "CPRIVATE", threadTs, text: "Should not send" }, eventGoalCtx)).error, "not_allowed");
  assert.equal(f.all("chat.postMessage").length, postsBeforePause);

  // 4. Ordinary non-goal web scheduled task or standalone event run stays excluded.
  const schedCtx = makeWebCtx({ scheduledOccurrenceId: randomUUID(), scheduledSegmentId: randomUUID(), scheduledContextMode: "task" });
  assert.deepEqual(Object.keys(await evalTools(schedCtx)), []);
  const eventCtx = makeWebCtx({ eventRunId: randomUUID(), scheduledSegmentId: randomUUID() });
  assert.deepEqual(Object.keys(await evalTools(eventCtx)), []);

  // 5. Unlinked web user whose email does not match a full Slack member is refused cleanly.
  const otherUser = randomUUID(), otherMember = randomUUID();
  await db.insert(tables.user).values({ id: otherUser, email: `unlinked-${otherUser}@example.com`, name: "Unlinked", emailVerified: true });
  await db.insert(tables.member).values({ id: otherMember, organizationId: orgId, userId: otherUser, role: "member" });
  t.after(async () => { await db.delete(tables.user).where(eq(tables.user.id, otherUser)); });
  const unlinkedAuth = memberAuth("waka-web", { orgId, userId: otherUser, memberId: otherMember }, { webThreadId: webConversationThreadId(otherMember, "goal-" + randomUUID()) });
  const unlinkedCtx = { ...webCtx, session: { ...webCtx.session, auth: { current: unlinkedAuth, initiator: unlinkedAuth } } };
  const unlinkedTools = await evalTools(unlinkedCtx);
  await assert.rejects(unlinkedTools.list_slack_channels.execute({}, unlinkedCtx), /Could not verify your Slack account/);
  assert.equal((await unlinkedTools.read_slack_channel_history.execute({ channel: "#sales" }, unlinkedCtx)).error, "not_allowed");
  assert.equal((await unlinkedTools.post_to_slack_channel.execute({ channel: "#sales", text: "Hi" }, unlinkedCtx)).error, "not_allowed");

  const previous = globalThis.fetch;
  for (const flags of [{ is_restricted: true }, { is_ultra_restricted: true }, { is_external: true }, { is_stranger: true }, { team_id: "TOTHER" }]) {
    const mock = t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const response = await previous(url, init);
      if (!String(url).endsWith("/users.lookupByEmail")) return response;
      const { user } = await response.json();
      return Response.json({ ok: true, user: { ...user, ...flags } });
    });
    await assert.rejects(webTools.list_slack_channels.execute({}, webCtx), /Could not verify your Slack account/);
    assert.equal((await webTools.read_slack_channel_history.execute({ channel: "COTHER" }, webCtx)).error, "not_allowed");
    mock.mock.restore();
  }

  // 6. Disconnected Slack hides all four tools on web.
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId));
  assert.deepEqual(Object.keys(await evalTools(webCtx)), []);
});
