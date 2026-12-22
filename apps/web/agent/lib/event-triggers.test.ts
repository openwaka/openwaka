import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import {
  changeEventHandler, createEventTrigger, db, enqueueEvent, eventTriggers, expireEventRuns, finishEventRun,
  issueWebhookSetup, openChannelSecret, tables, transaction, webhookSetup,
} from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq, sql } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { triggerRequest } from "../../lib/api/event-triggers";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import triggers from "../tools/event_triggers";
import { receiveSlackMessage, receiveWebhook } from "./event-dispatch";
import { SLACK_EVENT_ACCESS_CACHE_PREFIX } from "./slack-event-access";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { parseJsonValue } = requireEve("#shared/json.js");
const evaluate = dynamicEvaluate(triggers);
after(() => db.$client.end());

const instruction = { title: "Orders", instruction: "Summarize the new order." };
const webhook = { kind: "webhook", name: "Store", authMode: "hmac_sha256" } as const;

async function workspace(t: TestContext) {
  // tsx loads the Web channel as CommonJS. Chat SDK exposes only its import condition.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  t.after(() => hook.deregister());
  const w = await slackWorkspace(t);
  const other = await makeTestUser();
  t.after(() => dropTestUsers([other]));
  await makeTestMember(w.orgId, other);
  const peer = { organizationId: w.orgId, userId: other };
  const actor = { organizationId: w.orgId, userId: w.userId };
  const ctx = { session: { auth: { current: memberAuth("waka-web", w) } } };
  return { ...w, actor, peer, ctx };
}

test("setup is manager-only, read-only on GET, expires in 30 minutes, and concurrent reveals have one winner", async t => {
  const { actor, peer } = await workspace(t);
  const before = Date.now();
  const { token, sourceId } = await createEventTrigger(actor, webhook, instruction);
  assert.ok(token);
  const row = (await db.query.eventSource.findFirst({ where: { id: sourceId } }))!;
  assert.ok(row.setupTokenExpiresAt!.getTime() >= before + 1800000);
  assert.ok(row.setupTokenExpiresAt!.getTime() <= Date.now() + 1800000);
  assert.notEqual(row.setupTokenHash, token);
  assert.equal(await issueWebhookSetup(peer, sourceId), null);
  assert.equal((await webhookSetup(token, peer.userId, true)).state, "missing");
  assert.deepEqual(await webhookSetup(token, actor.userId, false), { state: "ready" });
  const attempts = await Promise.all([1, 2].map(() => webhookSetup(token, actor.userId, true)));
  assert.deepEqual(attempts.map(r => r.state).sort(), ["expired", "ready"]);
  const result = attempts.find(r => r.state === "ready");
  assert.equal(result?.secret, openChannelSecret(row.webhookSecretSealed!));
  assert.match(result!.secret!, /^[a-f0-9]{64}$/);
  const visible = JSON.stringify(await eventTriggers(actor));
  for (const value of [result!.secret!, token, row.setupTokenHash!, row.webhookSecretSealed!]) assert.ok(!visible.includes(value));
  const fresh = await issueWebhookSetup(actor, sourceId);
  assert.ok(fresh);
  assert.equal((await webhookSetup(token, actor.userId, false)).state, "missing");
  // Non-UTC Postgres sessions ahead of UTC (e.g. Asia/Shanghai) must compare setupTokenExpiresAt against UTC, not local session time.
  const tzReveal = await transaction(async tx => {
    await tx.execute(sql`SET LOCAL TIME ZONE 'Asia/Shanghai'`);
    return webhookSetup(fresh, actor.userId, true, tx);
  });
  assert.equal(tzReveal.state, "ready");
  assert.equal(tzReveal.secret, openChannelSecret(row.webhookSecretSealed!));
  const afterTz = await issueWebhookSetup(actor, sourceId);
  assert.ok(afterTz);
  await db.update(tables.eventSource).set({ setupTokenExpiresAt: new Date(0) }).where(eq(tables.eventSource.id, sourceId));
  assert.equal((await webhookSetup(afterTz, actor.userId, true)).state, "expired");
});

test("team webhook management, handler deletion, source preservation, and SDK event privacy", async t => {
  const { actor, peer } = await workspace(t);
  setSessionResolverForTests(async () => actor.userId);
  t.after(() => setSessionResolverForTests());
  const collector = captureProductEvents(t);
  const res = await triggerRequest(new Request("https://example.test/", {
    method: "POST", body: JSON.stringify({ ...instruction, name: "Secret label" }),
  }), { params: Promise.resolve({ orgId: actor.organizationId }) });
  assert.equal(res.status, 201);
  const { handlerId, sourceId } = await res.json();
  const event = await collector.next();
  assert.equal(event.event, "waka_event_handler_changed");
  assert.equal(event.distinct_id, actor.userId);
  assert.equal(event.properties.org_id, actor.organizationId);
  assert.doesNotMatch(JSON.stringify(event), /Secret label|Orders|webhook-setup|Summarize/);
  assert.equal((await eventTriggers(peer)).items[0].canManage, false);
  assert.equal(await changeEventHandler(peer, handlerId, "delete"), null);
  const sibling = await createEventTrigger(actor, { sourceId }, instruction);
  await changeEventHandler(actor, handlerId, "delete");
  const list = await eventTriggers(peer);
  assert.equal(list.sources.length, 1);
  assert.equal(list.items[0].id, sibling.handlerId);
  await collector.none();
});

test("three consecutive failures including timeouts pause only the failed handler", async t => {
  const { actor, orgId } = await workspace(t);
  const { handlerId, sourceId } = await createEventTrigger(actor, webhook, instruction);
  const next = async () => (await enqueueEvent(orgId, sourceId, 1)).runs[0].id;
  await finishEventRun(await next(), "failed", "Failed");
  await finishEventRun(await next(), "completed");
  await Promise.all([await next(), await next()].map(id => finishEventRun(id, "failed", "Failed")));
  const timed = await next();
  await db.update(tables.eventHandlerRun).set({ createdAt: new Date(0) }).where(eq(tables.eventHandlerRun.id, timed));
  await expireEventRuns();
  await finishEventRun(timed, "completed");
  const [item] = (await eventTriggers(actor)).items;
  assert.equal(item.consecutiveFailures, 3);
  assert.equal(item.status, "paused");
  assert.match(item.lastError!, /timed out/);
  assert.equal((await enqueueEvent(orgId, sourceId, 0)).runs.length, 0);
  assert.equal((await changeEventHandler(actor, handlerId, { status: "active" }))?.consecutiveFailures, 0);
});

test("rolling admission counts events once and bounds concurrent workspace backlog across sources", async t => {
  const { actor, orgId } = await workspace(t);
  const first = await createEventTrigger(actor, webhook, instruction);
  const second = await createEventTrigger(actor, webhook, instruction);
  await db.insert(tables.chatStateCache).values({
    keyPrefix: "event-source", cacheKey: first.sourceId, value: JSON.stringify(Array(239).fill(Date.now())),
  });
  const results = await Promise.all([1, 2].map(() => enqueueEvent(orgId, first.sourceId, 5)));
  assert.deepEqual(results.map(r => r.status).sort(), [202, 429]);
  await db.insert(tables.eventHandlerRun).values(Array.from({ length: 238 }, () => ({
    organizationId: orgId, sourceId: first.sourceId, handlerId: first.handlerId, status: "running" as const,
  })));
  assert.equal((await enqueueEvent(orgId, second.sourceId, 5)).status, 202);
  assert.equal((await enqueueEvent(orgId, second.sourceId, 5)).status, 429);
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  for (const table of [tables.eventHandlerRun, tables.eventHandler, tables.eventSource]) {
    assert.equal(await db.$count(table, eq(table.organizationId, orgId)), 0);
  }
});

test("webhook receiver dispatches signed bytes with a billing anchor and rejects plain or paused requests", async t => {
  const { actor, orgId } = await workspace(t);
  const deliveries: string[] = [];
  const pending: Promise<unknown>[] = [];
  const to = (() => ({ send: async (text: string) => deliveries.push(text) })) as unknown as RouteHandlerArgs["to"];
  for (const authMode of ["shared_token", "hmac_sha256"] as const) {
    const { sourceId, token, handlerId } = await createEventTrigger(actor, { ...webhook, authMode }, instruction);
    const result = await webhookSetup(token!, actor.userId, true);
    assert.ok(result.state === "ready" && result.secret);
    const body = "An order";
    const send = (headers: Record<string, string>) => receiveWebhook(new Request("https://example.test", {
      method: "POST", headers, body,
    }), { params: { sourceId }, to, waitUntil: p => { pending.push(p); } });
    const headers: Record<string, string> = authMode === "shared_token" ? { Authorization: "Bearer " + result.secret } :
      { "X-Waka-Signature": createHmac("sha256", result.secret).update(body).digest("hex") };
    assert.equal((await send({})).status, 401);
    assert.equal((await send(headers)).status, 202);
    await Promise.all(pending);
    const run = await db.query.eventHandlerRun.findFirst({ where: { organizationId: orgId, handlerId } });
    assert.ok(run?.turnMessageId);
    assert.doesNotMatch(run.eventSummary!, /An order/);
    assert.match(deliveries.at(-1)!, /<untrusted-event-payload>/);
    await db.update(tables.eventSource).set({ status: "paused" }).where(eq(tables.eventSource.id, sourceId));
    assert.equal((await send(headers)).status, 409);
  }
  assert.equal(deliveries.length, 2);
});

test("Slack sources including all-channel listeners remain private from admins and cascade on membership deletion", async t => {
  const { actor, peer, memberId, orgId, room } = await workspace(t);
  const { slackTeamId, botUserId } = (await db.query.slackConnection.findFirst({ where: { organizationId: orgId } }))!;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, peer.userId));
  const connection = { slackTeamId, organizationId: orgId, botUserId };
  const { handlerId, sourceId } = await createEventTrigger(actor, { kind: "slack_channel", name: "All", slackTeamId, slackChannelId: null }, instruction);
  assert.deepEqual(await eventTriggers(peer), { sources: [], items: [] });
  assert.equal(await changeEventHandler(peer, handlerId, "delete"), null);
  await assert.rejects(createEventTrigger(peer, { sourceId }, instruction));
  const send = t.mock.fn();
  const fire = () => receiveSlackMessage((() => ({ send })) as unknown as RouteHandlerArgs["to"], connection,
    { type: "message", channel: "CPRIVATE", user: "ULISTENER", text: "Private", ts: "1.0" });
  await fire();
  assert.equal(send.mock.callCount(), 0);
  room.members.push("USENDER");
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND cache_key LIKE ${`${orgId}:%`}`);
  await fire();
  assert.equal(send.mock.callCount(), 1);
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND cache_key LIKE ${`${orgId}:%`}`);
  assert.equal(await db.$count(tables.eventSource, eq(tables.eventSource.id, sourceId)), 0);
  assert.equal(await db.$count(tables.eventHandlerRun, eq(tables.eventHandlerRun.handlerId, handlerId)), 0);
});

test("tool discovery, responder identity and link redaction do not depend on handler state", async t => {
  const { ctx, room, makeContext, peer } = await workspace(t);
  const tools = await evaluate(ctx);
  const tool = tools.create_event_trigger;
  const principal = ctx.session.auth.current;
  assert.equal(tool.approval.response({ request: { principal }, response: { principal } }).status, "allowed");
  assert.equal(tool.approval.response({ request: { principal }, response: { principal: { ...principal, principalId: peer.userId } } }).status, "rejected");
  const result = await tool.toModelOutput({ sourceId: "example", setupUrl: "https://example.test/webhook-setup/private" });
  assert.doesNotMatch(JSON.stringify(result), /webhook-setup|private/);
  for (const flag of ["external", "guest", "unavailable"] as const) {
    room[flag] = true;
    assert.equal(await evaluate(makeContext("CPUBLIC")), null);
    room[flag] = false;
  }
});

test("interactive tools require approval, preview without tools or delivery, and recheck identity", async t => {
  const { ctx, actor, makeContext, orgId, userId, memberId } = await workspace(t);
  const tools = await evaluate(ctx);
  const create = tools.create_event_trigger;
  const manage = tools.manage_event_trigger;
  for (const name of ["create_event_trigger", "manage_event_trigger", "test_event_trigger"]) assert.equal(tools[name].availableInSubagents, false);
  assert.equal(await create.approval.request({}), "user-approval");
  const input = { ...instruction, kind: "slack_channel", slackChannel: "CPUBLIC" };
  await assert.rejects(create.execute(input, ctx), /Approval/);
  const approved = { ...ctx, approval: { decision: "approve" } };
  const created = await create.execute(input, approved);
  parseJsonValue(created);
  const { handlerId, sourceId } = created;
  // Populate lastEventAt and lastRunAt timestamps so Eve JSON serialization catches any leaked Date values.
  const { runs } = await enqueueEvent(orgId, sourceId, 16);
  await finishEventRun(runs[0].id, "completed", null, "Done");
  const list = tools.list_event_triggers;
  const listed = await list.execute({}, ctx);
  parseJsonValue(listed);
  assert.equal(listed.items.length, 1);
  assert.equal(typeof listed.items[0].lastRunAt, "string");
  assert.equal(typeof listed.sources[0].lastEventAt, "string");
  assert.equal((await list.execute({}, makeContext("CPUBLIC"))).items.length, 0);
  assert.equal(await manage.approval.request({ toolInput: { action: "delete", handlerId } }), "user-approval");
  await assert.rejects(manage.execute({ action: "delete", handlerId }, ctx), /Approval/);
  parseJsonValue(await manage.execute({ action: "pause", handlerId }, ctx));
  assert.equal((await eventTriggers(actor)).items[0].status, "paused");
  process.env.WAKA_MODEL_BASE_URL = "https://model.test/v1";
  process.env.WAKA_MODEL = "test";
  process.env.WAKA_MODEL_CONTEXT_TOKENS = "8000";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), "https://model.test/v1/chat/completions");
    const request = JSON.parse(String(init.body));
    assert.ok(!request.tools?.length);
    assert.match(JSON.stringify(request.messages), /untrusted-event-payload/);
    return Response.json({ id: randomUUID(), created: 1, model: "test", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Proposed message" } }] });
  });
  const preview = await tools.test_event_trigger.execute({ handlerId, samplePayload: "Order" }, ctx);
  parseJsonValue(preview);
  assert.deepEqual(preview, { dryRun: true, messages: ["Proposed message"] });
  assert.equal((await db.query.eventHandlerRun.findFirst({ where: { handlerId, status: "dry_run" } }))?.status, "dry_run");
  parseJsonValue(await manage.execute({ action: "delete", handlerId }, approved));
  const scheduled = { session: { auth: { current: memberAuth("waka-web", { orgId, memberId, userId }, { scheduledOccurrenceId: "run" }) } } };
  assert.equal(await evaluate(scheduled), null);
  await assert.rejects(list.execute({}, scheduled), /verified internal/);
});
