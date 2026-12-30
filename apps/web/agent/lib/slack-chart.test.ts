import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, readParts, tables } from "@waka/db";
import { emptySessionView } from "eve/events";
import { sessions } from "eve/server";

import { getReminderDetailForOrg, turnSentContent } from "../../lib/api/reminders-api";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import scheduledHook from "../hooks/scheduled";
import slackChart from "../tools/slack_chart";
import { readPrivateChats, rememberPrivateChat } from "./private-chats";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { markExternalSlackTurn } from "./slack-external-review";
import { slackWorkspace } from "./slack-room-fixture";
import { readSlackThreadCache, readWakaSlackPost } from "./slack-thread-cache";
import { slackWebhookContext } from "./slack-webhook";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
after(() => db.$client.end());

const bar = { title: "Orders", type: "bar", categories: ["Q1", "Q2"],
  series: [{ name: "East", values: [0, 10] }, { name: "West", values: [-2, 1.5] }], xLabel: "Quarter", yLabel: "Change" };
const pie = { title: "Sales", type: "pie", segments: [{ label: "East", value: 7 }, { label: "West", value: 3 }] };

async function setup(t: TestContext, reject = false) {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("CROOM");
  const connection = await slackConnectionForTeam(ctx.channel.metadata.teamId, true);
  assert.ok(connection);
  const posts: Record<string, unknown>[] = [];
  const ts = (Date.now() / 1000).toFixed(6);
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith("/chat.postMessage")) return previous(input, init);
    const raw = String(init?.body);
    const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (typeof body.blocks === "string") body.blocks = JSON.parse(body.blocks);
    posts.push(body);
    return Response.json(reject ? { ok: false, error: "invalid_blocks" } : { ok: true, channel: body.channel, ts });
  });
  const tools = (context = ctx) => dynamicEvaluate(slackChart)({ ...context, view: emptySessionView() });
  const tool = (await tools()).send_slack_chart;
  const send = (input: object, context = ctx, sender = tool) => slackWebhookContext.run({ connection }, () =>
    sender.execute(sender.inputSchema.parse(input), { ...context, callId: randomUUID() }));
  return { ...f, ctx, tools, send, posts, ts, connection, schema: tool.inputSchema };
}

for (const type of ["bar", "line", "area"]) test(type + " posts a single native chart and one fallback line per series", async t => {
  const { posts, send, connection, ts } = await setup(t);
  await send({ ...bar, type });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, "CROOM");
  assert.equal(posts[0].thread_ts, "123.456");
  assert.deepEqual(posts[0].blocks, [{ type: "data_visualization", title: "Orders", chart: {
    type, axis_config: { categories: bar.categories, x_label: "Quarter", y_label: "Change" },
    series: [
      { name: "East", data: [{ label: "Q1", value: 0 }, { label: "Q2", value: 10 }] },
      { name: "West", data: [{ label: "Q1", value: -2 }, { label: "Q2", value: 1.5 }] },
    ],
  } }]);
  assert.equal(posts[0].text, "Orders\nEast: Q1: 0, Q2: 10\nWest: Q1: -2, Q2: 1.5");
  assert.equal(await readWakaSlackPost(connection.id, "CROOM", "123.456"), ts);
  assert.equal((await readSlackThreadCache(connection.id, "CROOM", "123.456"))?.messages[0].text, posts[0].text);
});

test("long funnel labels get a key in the same post and a single series keeps only one copy of its name", async t => {
  const { send, posts } = await setup(t);
  const categories = ["Started Slack setup", "Slack connected", "Sent a message", "Sent a message again today"];
  const takeaway = "Most people dropped off before sending a message.";
  await send({ title: "Last 7 days", type: "bar", categories, takeaway, yLabel: "people",
    series: [{ name: "People", values: [60, 55, 20, 15] }] });
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].blocks, [
    { type: "markdown", text: takeaway },
    { type: "data_visualization", title: "Last 7 days", chart: {
      type: "bar", axis_config: { categories: ["1", "2", "3", "4"] },
      series: [{ name: "People", data: [
        { label: "1", value: 60 }, { label: "2", value: 55 }, { label: "3", value: 20 }, { label: "4", value: 15 },
      ] }],
    } },
    { type: "section", text: { type: "plain_text", text: "1. Started Slack setup\n2. Slack connected\n3. Sent a message\n4. Sent a message again today" } },
  ]);
  assert.equal(posts[0].text, takeaway + "\nLast 7 days\nPeople: Started Slack setup: 60, Slack connected: 55, Sent a message: 20, Sent a message again today: 15");
});

test("takeaways use Slack reply Markdown without broadcasting or turning IDs into mentions", async t => {
  const { send, posts } = await setup(t);
  const takeaway = "**June led**\n- [Report](https://example.org/report)\n- https://example.org/data";
  await send({ ...bar, takeaway });
  const blocks = posts[0].blocks;
  assert.ok(Array.isArray(blocks));
  assert.deepEqual(blocks[0], { type: "markdown", text:
    "**June led**\n- [Report](https://example.org/report)\n- [https://example.org/data](https://example.org/data)" });
  await send({ ...pie, takeaway: "FYI <!channel> @here <@U123456789|Manager> @U987654321 <!subteam^S1234>" });
  assert.doesNotMatch(JSON.stringify(posts[1]), /<[@!]|@here/);
  assert.match(JSON.stringify(posts[1].blocks), /&lt;!channel&gt;/);
  assert.match(JSON.stringify(posts[1].blocks), /&lt;@U987654321&gt;/);
});

test("web chat can read the confirmed takeaway from the member's own Slack DM after settlement", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_NATIVE_CLIENT = f.orgId;
  const dm = f.makeContext("DROOM");
  await rememberPrivateChat(dm.session);
  const input = { ...bar, takeaway: "**June led.**" };
  const output = await f.send(input, dm, (await f.tools(dm)).send_slack_chart);
  const turnId = dm.turn.id;
  t.mock.method(sessions, "attach", () => ({ async *stream() {
    yield { type: "turn.started", data: { turnId, follows: null } };
    yield { type: "call.requested", scope: { turnId }, data: { callId: "chart", capability: { name: "send_slack_chart" }, input } };
    yield { type: "call.settled", scope: { turnId }, data: { callId: "chart", outcome: "completed", output } };
    yield { type: "turn.settled", data: { turnId, outcome: "completed", reply: [] } };
  } }));
  const { chats } = await readPrivateChats(f, "slack");
  assert.deepEqual(chats[0]?.messages, [{ from: "waka", text: input.takeaway }]);
});

test("web run history shows delivery after settlement but keeps Slack message bodies private", async t => {
  const f = await setup(t);
  const { ctx, task } = await scheduledToolsContext(f, "CROOM");
  const takeaway = "**June led.** See [orders](https://example.org/orders).";
  await f.send({ ...bar, takeaway }, ctx, (await f.tools(ctx)).send_slack_chart);
  await scheduledHook.events["turn.settled"]!({ data: { outcome: "completed", turnId: ctx.turn.id } } as never,
    { ...ctx, view: emptySessionView(), end() {} } as never);
  const detail = await getReminderDetailForOrg({ organizationId: f.orgId, userId: f.userId }, task.id);
  assert.equal(detail?.runs[0]?.status, "delivered");
  assert.equal(detail?.runs[0]?.taskOutcome, "completed");
  assert.deepEqual(detail?.runs[0]?.messages, []);
  const { scheduledSegmentId: id } = ctx.session.auth.current.attributes as Record<string, string>;
  const segment = await db.query.message.findFirst({ where: { id }, columns: { parts: true } });
  assert.deepEqual(turnSentContent([{ role: "assistant", parts: readParts(segment!.parts) }]).messages, [takeaway]);
  assert.equal(f.posts.length, 1);
  assert.equal(await readWakaSlackPost(f.connection.id, "CROOM", f.ts), f.ts);
});

test("short Chinese labels stay on the axis and a long label switches every series to the same numbered ticks", async t => {
  const { send, posts } = await setup(t);
  const categories = ["开始", "发送消息"];
  const series = [{ name: "本周", values: [3, 2] }, { name: "上周", values: [4, 0] }];
  const input = { title: "使用漏斗", type: "bar", categories, yLabel: "人数", series };
  await send({ ...input, series: [series[0]] });
  await send({ ...input, categories: ["开始", "发送第一条消息"] });
  for (const [i, ticks] of [categories, ["1", "2"]].entries()) {
    const blocks = posts[i].blocks;
    assert.ok(Array.isArray(blocks));
    assert.equal(blocks.length, i + 1);
    assert.deepEqual(blocks[0].chart.axis_config, { categories: ticks, y_label: "人数" });
    assert.deepEqual(blocks[0].chart.series, series.slice(0, i + 1).map(({ name, values }) =>
      ({ name, data: ticks.map((label, index) => ({ label, value: values[index] })) })));
  }
  assert.match(String(posts[1].text), /上周: 开始: 4, 发送第一条消息: 0/);
});

test("identical pie charts share one delivery and analytics event, changed data sends again", async t => {
  const { posts, send } = await setup(t);
  const events = captureProductEvents(t);
  await Promise.all([send(pie), send(pie)]);
  await send(pie);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].blocks, [{ type: "data_visualization", title: "Sales", chart: { type: "pie", segments: pie.segments } }]);
  assert.equal(posts[0].text, "Sales\nEast: 7, West: 3");
  const event = await events.next();
  assert.equal(event.event, "waka_reply_delivery_finished");
  assert.equal(event.properties.outcome, "sent");
  assert.doesNotMatch(JSON.stringify(event), /Sales|East|West/);
  await events.none();
  await send({ ...pie, segments: [{ label: "East", value: 8 }] });
  assert.equal(posts.length, 2);
  await events.next();
});

test("the schema rejects mixed shapes and out-of-range data without trimming the dataset", async t => {
  const { schema } = await setup(t);
  const long = "x".repeat(21);
  const values = Array.from({ length: 20 }, (_, i) => i);
  const full = { ...bar, title: "x".repeat(50), categories: values.map(String),
    series: Array.from({ length: 12 }, (_, i) => ({ name: String(i), values })) };
  assert.deepEqual(schema.parse(full), full);
  assert.throws(() => schema.parse({ ...full, categories: [...full.categories, "21"] }), /Aggregate.*Doc/);
  assert.throws(() => schema.parse({ ...full, series: [{ name: "A", values: [...values, 21] }] }), /Aggregate.*Doc/);
  for (const extra of [
    { title: " " }, { title: "x".repeat(51) }, { xLabel: "x".repeat(51) }, { yLabel: "x".repeat(51) },
    { categories: ["x".repeat(101), "Feb"] }, { categories: ["A", "A"] }, { series: [] }, { series: [...full.series, bar.series[0]] },
    { takeaway: " " }, { takeaway: "x".repeat(3001) },
    { series: [bar.series[0], bar.series[0]] }, { series: [{ name: long, values: [1, 2] }] },
    { series: [{ name: "A", values: [1] }] }, { series: [{ name: "A", values: [1, Infinity] }] },
    { segments: pie.segments }, { type: "pie" }, { type: "scatter" }, { channel: "COTHER" },
  ]) assert.throws(() => schema.parse({ ...bar, ...extra }));
  for (const segments of [[], Array(13).fill(pie.segments[0]), [{ label: long, value: 2 }],
    [{ label: "A", value: 0 }], [{ label: "B", value: -1 }]]) assert.throws(() => schema.parse({ ...pie, segments }));
  assert.throws(() => schema.parse({ ...pie, xLabel: "x" }));
});

test("invalid_blocks asks for a Markdown table and records no delivery", async t => {
  const { posts, send, connection } = await setup(t, true);
  const events = captureProductEvents(t);
  await assert.rejects(send(bar), /invalid_blocks.*Markdown table/);
  await assert.rejects(send(bar), /invalid_blocks/);
  assert.equal(posts.length, 1);
  assert.equal(await readWakaSlackPost(connection.id, "CROOM", "123.456"), null);
  assert.equal((await events.next()).properties.outcome, "failed");
  await events.none();
});

test("live audience, sticky review and thread checks prevent sends even through a previously offered tool", async t => {
  const f = await setup(t);
  for (const flag of ["external", "guest", "unavailable"] as const) {
    f.room[flag] = true;
    assert.equal(await f.tools(f.makeContext("CROOM")), null);
    await assert.rejects(f.send(bar), /audience/);
    f.room[flag] = false;
  }
  for (const metadata of [{ channelId: "COTHER" }, { threadTs: "2.2" }, { installationTeamId: "TOTHER" }]) {
    const other = f.makeContext("CROOM");
    Object.assign(other.channel.metadata, metadata);
    await assert.rejects(f.send(bar, other), /thread/);
  }
  await markExternalSlackTurn(f.orgId, f.ctx.session.id, f.ctx.turn.id, f.userId);
  assert.equal(await f.tools(), null);
  await assert.rejects(f.send(bar), /audience/);
  assert.equal(f.posts.length, 0);
});

test("scheduled channel posts use the approved root and recheck the audience", async t => {
  const f = await setup(t);
  const { ctx } = await scheduledToolsContext(f, "CROOM");
  const tool = (await f.tools(ctx)).send_slack_chart;
  await f.send(bar, ctx, tool);
  assert.equal(f.posts[0].channel, "CROOM");
  assert.equal(f.posts[0].thread_ts, undefined);
  assert.equal(await readWakaSlackPost(f.connection.id, "CROOM", f.ts), f.ts);
  f.room.unavailable = true;
  await assert.rejects(f.send(pie, ctx, tool), /audience/);
  assert.equal(f.posts.length, 1);
});

test("Slack Connect uses reply policy in chat and new post policy for scheduled runs", async t => {
  const f = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const { ctx } = await scheduledToolsContext(f, "CROOM:123.456");
  f.room.external = true;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: f.ctx.channel.metadata.teamId, slackChannelId: "CROOM",
    allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "preview",
  });
  const chat = f.makeContext("CROOM");
  await f.send(pie, chat, (await f.tools(chat)).send_slack_chart);
  assert.equal(await f.tools(ctx), null);
  await assert.rejects(f.send(bar, ctx), /audience/);
  assert.equal(f.posts.length, 1);
});

test("other channels never offer Slack charts", async t => {
  const f = await setup(t);
  for (const channel of ["waka-web", "waka-whatsapp", "waka-imessage", "waka-telegram", "waka-teams"] as const) {
    f.ctx.session.auth.current = memberAuth(channel, f);
    assert.equal(await f.tools(), null);
    await assert.rejects(f.send(bar), /Slack conversation/);
  }
  assert.equal(f.posts.length, 0);
});
