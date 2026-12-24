import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { emptySessionView } from "eve/events";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import slackChart from "../tools/slack_chart";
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
    { categories: [long, "Feb"] }, { categories: ["A", "A"] }, { series: [] }, { series: [...full.series, bar.series[0]] },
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
