import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import sharp from "sharp";
import { db, isJobId, jobPrefix, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq, inArray, sql } from "drizzle-orm";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { readJob, startJob } from "../../lib/jobs";
import userSettings from "../tools/user_settings";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth, MEMBER_AUTHENTICATORS } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const evaluate = dynamicEvaluate(userSettings);
after(() => db.$client.end());

function webChat(f: Awaited<ReturnType<typeof slackWorkspace>>, webThreadId?: string, app: (typeof MEMBER_AUTHENTICATORS)[number] = "waka-web") {
  const ctx = f.makeContext("CROOM");
  ctx.session.auth.current = ctx.session.auth.initiator = memberAuth(app, f, webThreadId ? { webThreadId } : {});
  return ctx;
}

/** A teammate's membership, and what both keep about their conversations is gone after the test. */
async function colleague(t: TestContext, f: Awaited<ReturnType<typeof slackWorkspace>>) {
  const userId = await makeTestUser(), memberId = `m-${f.orgId}-${userId}`;
  await makeTestMember(f.orgId, userId);
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(inArray(tables.chatStateCache.keyPrefix, [f.memberId, memberId].map(jobPrefix)));
    await dropTestUsers([userId]);
  });
  return { memberId };
}

test("a member reads and changes only their own settings, without an approval", async t => {
  const f = await slackWorkspace(t);
  Object.assign(process.env, { WAKA_MODEL: "", WAKA_MODEL_BASE_URL: "" });
  const events = captureProductEvents(t);
  const ctx = webChat(f);
  const { user_settings: tool } = await evaluate(ctx);
  assert.equal(tool.approval, undefined);
  assert.equal(tool.availableInSubagents, false);
  const before = await tool.execute({ action: "get" }, ctx);
  assert.deepEqual([before.name, before.defaultModel], ["Member", null]);
  assert.ok(before.availableModels.some((model: { id: string }) => model.id === "anthropic/claude-haiku-5.5"));
  assert.doesNotMatch(JSON.stringify(before), /@example\.test/);

  const saved = await tool.execute({ action: "update", name: "  Ada ", locale: "de", timeZone: "Europe/Berlin", defaultModel: "anthropic/claude-haiku-5.5" }, ctx);
  assert.deepEqual([saved.ok, saved.settings.name, saved.settings.locale, saved.settings.timeZone, saved.settings.defaultModel],
    [true, "Ada", "de", "Europe/Berlin", "anthropic/claude-haiku-5.5"]);
  const sent = [await events.next(), await events.next(), await events.next()];
  assert.deepEqual(sent.map(event => [event.event, event.distinct_id, ownProperties(event).source, ownProperties(event).scope, ownProperties(event).setting_class]).sort(), [
    ["waka_preference_changed", f.userId, "agent", "account", "language"],
    ["waka_preference_changed", f.userId, "agent", "account", "time_zone"],
    ["waka_preference_changed", f.userId, "agent", "member", "personalDefaultModel"],
  ]);
  assert.doesNotMatch(JSON.stringify(sent.map(ownProperties)), /Ada|Berlin|haiku/);
  await events.none();

  const reset = await tool.execute({ action: "update", defaultModel: null }, ctx);
  assert.deepEqual([reset.settings.name, reset.settings.defaultModel], ["Ada", null]);
  // The team's settings stay as they were.
  assert.equal((await db.query.organization.findFirst({ where: { id: f.orgId } }))?.defaultModel, null);
});

test("summary preference is personal and only changes in interactive private chats", async t => {
  const f = await slackWorkspace(t);
  const ctx = webChat(f);
  const { user_settings: tool } = await evaluate(ctx);
  const events = captureProductEvents(t);
  const update = { action: "update", taskSummaries: false };
  process.env.WAKA_FLAG_TASK_SUMMARIES = "another-team";
  assert.equal("taskSummaries" in await tool.execute({ action: "get" }, ctx), false);
  await assert.rejects(tool.execute(update, ctx), /not available/);
  delete process.env.WAKA_FLAG_TASK_SUMMARIES;
  assert.equal((await tool.execute({ action: "get" }, ctx)).taskSummaries, true);
  assert.equal((await tool.execute(update, ctx)).settings.taskSummaries, false);
  assert.equal(ownProperties(await events.next()).setting_class, "taskSummaries");
  const room = f.makeContext("CROOM");
  assert.equal("taskSummaries" in await tool.execute({ action: "get" }, room), false);
  await assert.rejects(tool.execute({ ...update, taskSummaries: true }, room), /one-to-one/);
  const { ctx: scheduled } = await scheduledToolsContext(f, "web", "personal");
  await assert.rejects(tool.execute(update, scheduled), /verified internal chat/);
  assert.equal((await tool.execute({ action: "get" }, ctx)).taskSummaries, false);
});

test("department changes need a private interactive chat and never appear in shared settings", async t => {
  const f = await slackWorkspace(t);
  const ctx = webChat(f);
  const { user_settings: tool } = await evaluate(ctx);
  const events = captureProductEvents(t);
  assert.equal((await tool.execute({ action: "get" }, ctx)).department, null);
  for (const department of ["operations", null]) {
    const result = await tool.execute({ action: "update", department }, ctx);
    assert.deepEqual([result.settings.department, result.settings.departmentWaiting], [department, department !== null], "a member's choice waits for an admin");
    assert.deepEqual(ownProperties(await events.next()), { product: "waka", source: "agent", org_id: f.orgId, scope: "member", setting_class: "department", action: department === null ? "remove" : "set" });
  }
  for (const input of [{ action: "update", department: "unknown" }, { action: "get", department: null }, { action: "update", department: "sales", userId: "someone-else" }]) {
    await assert.rejects(tool.execute(input, ctx));
  }
  const shared = f.makeContext("CROOM");
  const inRoom = await tool.execute({ action: "get" }, shared);
  assert.deepEqual(["department" in inRoom, "departmentWaiting" in inRoom], [false, false]);
  await assert.rejects(tool.execute({ action: "update", department: "sales", name: "Changed" }, shared), /one-to-one/);
  assert.equal((await db.query.user.findFirst({ where: { id: f.userId } }))!.name, "Member");
  const { ctx: run } = await scheduledToolsContext(f, "web", "personal");
  assert.equal(await evaluate(run), null);
  await assert.rejects(tool.execute({ action: "update", department: "sales" }, run), /verified internal chat/);
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await assert.rejects(tool.execute({ action: "update", department: "sales" }, ctx), /verified internal chat|current team member/);
  await events.none();
});

test("a member uploads and removes only their own picture from a workspace file", async t => {
  const f = await slackWorkspace(t);
  const ctx = webChat(f);
  let bytes = await sharp({ create: { width: 270, height: 160, channels: 3, background: "#167b42" } }).withMetadata().png().toBuffer();
  const path = "/workspace/picture.png";
  const chat = { ...ctx, getSandbox: async () => ({
    run: async () => ({ exitCode: 0, stdout: path + "\n", stderr: "" }),
    readFile: async () => new Blob([new Uint8Array(bytes)]).stream(),
  }) };
  const { user_settings: tool } = await evaluate(chat);
  const events = captureProductEvents(t);
  const result = await tool.execute({ action: "update", picture: path }, chat);
  assert.equal(result.settings.hasPicture, true);
  assert.doesNotMatch(JSON.stringify(result), /base64|\/api\/members/);
  const stored = (await db.query.user.findFirst({ where: { id: f.userId } }))!.image!;
  const metadata = await sharp(Buffer.from(stored.split(",")[1]!, "base64")).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.exif], [128, 128, undefined]);
  assert.equal((await events.next()).properties.org_id, f.orgId);
  bytes = Buffer.from("<svg/>");
  await assert.rejects(tool.execute({ action: "update", picture: path }, chat), /photo_invalid/);
  await assert.rejects(tool.execute({ action: "update", picture: null, userId: "someone-else" }, chat), /Invalid tool/);
  assert.equal((await db.query.user.findFirst({ where: { id: f.userId } }))!.image, stored);
  await events.none();
  assert.equal((await tool.execute({ action: "update", picture: null }, chat)).settings.hasPicture, false);
  assert.equal((await db.query.user.findFirst({ where: { id: f.userId } }))!.image, null);
  assert.equal(ownProperties(await events.next()).action, "remove");
});

test("devices are listed and signed out only in the person's own one-to-one chat, and never the one in use", async t => {
  const f = await slackWorkspace(t);
  const teammate = await makeTestUser();
  t.after(() => dropTestUsers([teammate]));
  const day = 24 * 60 * 60_000, now = Date.now();
  const device = async (userId: string, userAgent: string | null, usedAgo = 0) => {
    const id = randomUUID(), at = new Date(now - usedAgo);
    await db.insert(tables.session).values({ id, token: `secret-${id}`, userId, userAgent, createdAt: at, updatedAt: at, expiresAt: new Date(now + day) });
    return id;
  };
  const left = async () => (await db.query.session.findMany({ where: { userId: { in: [f.userId, teammate] } }, columns: { id: true } })).map(({ id }) => id).sort();
  const here = await device(f.userId, "Setall (Mac)"), phone = await device(f.userId, "Setall (iPhone)", 3 * day), other = await device(f.userId, null), theirs = await device(teammate, "Setall (iPhone)");
  const chat = webChat(f);
  const { user_settings: tool } = await evaluate(chat);
  const all = await left();

  // A message that does not say where it came from, or names a device that is signed out by now.
  for (const deviceId of [undefined, randomUUID(), theirs]) {
    chat.session.auth.current = memberAuth("waka-web", f, { ...(deviceId && { webDeviceId: deviceId }) });
    await assert.rejects(tool.execute({ action: "sign_out_other_devices" }, chat), /cannot tell which device/);
  }
  chat.session.auth.current = memberAuth("waka-web", f, { webDeviceId: here });
  const { signedInDevices } = await tool.execute({ action: "get" }, chat);
  assert.deepEqual(signedInDevices, [
    { id: here, device: "Setall app on Mac", signedInAt: new Date(now).toISOString(), inUseNow: true },
    { id: other, device: "Unknown device", signedInAt: new Date(now).toISOString(), lastActive: "in the last 24 hours" },
    { id: phone, device: "Setall app on iPhone", signedInAt: new Date(now - 3 * day).toISOString(), lastActive: `around ${new Date(now - 3 * day).toISOString().slice(0, 10)}` },
  ]);

  const shared = f.makeContext("CROOM");
  assert.equal("signedInDevices" in await tool.execute({ action: "get" }, shared), false);
  const { ctx: run } = await scheduledToolsContext(f, "web", "personal");
  for (const input of [{ action: "sign_out_device", device: phone }, { action: "sign_out_other_devices" }]) {
    await assert.rejects(tool.execute(input, shared), /one-to-one/);
    await assert.rejects(tool.execute(input, run), /verified internal chat/);
  }
  for (const input of [{ action: "sign_out_device" }, { action: "sign_out_other_devices", device: phone }, { action: "get", device: phone }, { action: "sign_out_device", device: phone, name: "Ada" }]) {
    await assert.rejects(async () => tool.execute(input, chat), /sign_out_device/, JSON.stringify(input));
  }
  await assert.rejects(tool.execute({ action: "sign_out_device", device: here }, chat), /using that device now/);
  const refusal = (id: string) => tool.execute({ action: "sign_out_device", device: id }, chat).then(() => assert.fail(id), (error: Error) => error.message);
  assert.equal(await refusal(theirs), await refusal(randomUUID()));
  assert.deepEqual(await left(), all);

  const events = captureProductEvents(t);
  assert.equal((await tool.execute({ action: "sign_out_device", device: phone }, chat)).signedOut, 1);
  assert.deepEqual(await left(), [here, other, theirs].sort());
  const sent = await events.next();
  assert.deepEqual([sent.event, sent.distinct_id, ownProperties(sent)], ["waka_device_signed_out", f.userId, { product: "waka", source: "agent", scope: "one", count: 1 }]);
  assert.equal((await tool.execute({ action: "sign_out_other_devices" }, chat)).signedOut, 1);
  assert.deepEqual(await left(), [here, theirs].sort());
  assert.equal((await events.next()).properties.scope, "others");

  // In a chat app no sign-in to Waka is in use, so all of them go.
  const direct = f.makeContext("DROOM");
  assert.deepEqual((await tool.execute({ action: "get" }, direct)).signedInDevices.map(({ id, inUseNow }: { id: string; inUseNow?: true }) => [id, inUseNow]), [[here, undefined]]);
  assert.equal((await tool.execute({ action: "sign_out_other_devices" }, direct)).signedOut, 1);
  assert.deepEqual(await left(), [theirs]);
});

test("invalid values change nothing, and a single-model deployment offers no model choice", async t => {
  const f = await slackWorkspace(t);
  Object.assign(process.env, { WAKA_MODEL: "", WAKA_MODEL_BASE_URL: "" });
  const ctx = webChat(f);
  const { user_settings: tool } = await evaluate(ctx);
  const read = () => db.query.user.findFirst({ where: { id: f.userId }, columns: { name: true, locale: true, timeZone: true } });
  const before = await read();
  for (const [input, reason] of [
    [{ action: "update" }, /at least one/], [{ action: "get", name: "Ada" }, /Use update/],
    [{ action: "update", name: "Ada", timeZone: "Mars/Base" }, /IANA/], [{ action: "update", name: " " }, /./],
    [{ action: "update", name: "Ada", defaultModel: "vendor/unknown" }, /not available/], [{ action: "update", locale: "fr" }, /./],
    [{ action: "remember_context" }, /only one preference/], [{ action: "remember_context", preference: "  " }, /Invalid tool/],
    [{ action: "remember_context", preference: "x".repeat(1001) }, /Invalid tool/],
    [{ action: "remember_context", name: "Ada", preference: "Brief" }, /only one preference/],
    [{ action: "get", preference: "Brief" }, /remember_context/], [{ action: "update", preference: "Brief" }, /remember_context/],
    [{ action: "update", email: "new@example.test" }, /./], [{ action: "update", role: "admin" }, /./],
  ] as const) await assert.rejects(async () => tool.execute(input, ctx), reason, JSON.stringify(input));
  assert.deepEqual(await read(), before);

  process.env.WAKA_BILLING = "1";
  assert.equal((await tool.execute({ action: "get" }, ctx)).availableModels.length, 1);
  await assert.rejects(async () => tool.execute({ action: "update", name: "Ada", defaultModel: "anthropic/claude-opus-5.6" }, ctx), /Upgrade to Team/);
  assert.deepEqual(await read(), before);
  Object.assign(process.env, { WAKA_MODEL: "local-model", WAKA_MODEL_BASE_URL: "http://localhost:9999/v1" });
  const single = await tool.execute({ action: "get" }, ctx);
  assert.equal(single.modelChoiceAvailable, false);
  assert.equal("availableModels" in single, false);
  await assert.rejects(tool.execute({ action: "update", name: "Ada", defaultModel: null }, ctx), /single_model_endpoint/);
  assert.deepEqual(await read(), before);
});

test("chat-app members without a console account cannot use the settings tool, and unsafe contexts never see it", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("CROOM");
  const { user_settings: tool } = await evaluate(ctx);
  const input = { action: "update", name: "Changed", picture: null };
  for (const flag of ["external", "guest", "senderGuest", "unavailable"] as const) {
    f.room[flag] = true;
    assert.equal(await evaluate(f.makeContext("CROOM")), null, flag);
    await assert.rejects(tool.execute(input, ctx), /verified internal chat/, flag);
    f.room[flag] = false;
  }
  const { ctx: run } = await scheduledToolsContext(f, "web", "personal");
  assert.equal(await evaluate(run), null);
  await assert.rejects(tool.execute(input, run), /verified internal chat/);

  await db.update(tables.user).set({ email: "slack-t1-u1@slack.invalid" }).where(eq(tables.user.id, f.userId));
  const chat = webChat(f);
  assert.ok(await evaluate(chat), "the tool list must not depend on who speaks in a shared room");
  await assert.rejects(tool.execute(input, chat), /no Setall console account/);
  await assert.rejects(tool.execute({ action: "get" }, chat), /no Setall console account/);
  await assert.rejects(tool.execute({ action: "remember_context", preference: "Be brief." }, chat), /a Setall account/);
  assert.equal((await db.query.user.findFirst({ where: { id: f.userId } }))?.name, "Member");
});

test("a member renames, pins and archives the web conversation they are in, and takes it back", async t => {
  const f = await slackWorkspace(t), other = await colleague(t, f), job = randomUUID().replaceAll("-", "").slice(0, 24);
  const events = captureProductEvents(t);
  // Their colleague's conversation has the same ID, as two about one task do.
  for (const { memberId } of [f, other]) await startJob(memberId, job, { title: "Compare offers", service: null, taskId: null });
  const ctx = webChat(f, webThreadId(f.memberId, job)), { user_settings: tool } = await evaluate(ctx);
  const change = (conversation: object) => tool.execute({ action: "change_conversation", conversation }, ctx);
  const counted = async (...changes: string[]) => {
    const sent: Awaited<ReturnType<typeof events.next>>[] = [];
    while (sent.length < changes.length) sent.push(await events.next());
    assert.deepEqual(sent.map(event => [event.event, event.distinct_id, ownProperties(event)]),
      changes.map(change => ["waka_job_changed", f.userId, { source: "agent", product: "waka", org_id: f.orgId, change }]));
    await events.none();
  };
  const kept = { title: "Compare offers", pinned: false, archived: false };

  assert.deepEqual(await change({ title: " Office\n chairs " }), { ...kept, title: "Office chairs", previousTitle: "Compare offers" });
  await counted("rename");
  assert.deepEqual(await change({ title: "Compare offers" }), { ...kept, previousTitle: "Office chairs" }, "the old title is there to go back to");
  const long = await change({ title: "chair ".repeat(20) });
  assert.deepEqual([Array.from(long.title as string).length <= 80, long.title.endsWith("…")], [true, true]);
  await change({ title: "Compare offers" });
  await counted("rename", "rename", "rename");

  assert.deepEqual(await change({ pinned: true }), { ...kept, pinned: true });
  const archived = await change({ archived: true });
  assert.deepEqual(archived, { ...kept, pinned: true, archived: true, note: archived.note });
  assert.match(archived.note, /comes back/);
  assert.deepEqual(await change({ archived: false }), { ...kept, pinned: true });
  assert.deepEqual(await change({ pinned: false }), kept);
  await counted("pin", "archive", "restore", "unpin");
  assert.deepEqual(await change({ title: "Chairs", pinned: true, archived: true }), { title: "Chairs", pinned: true, archived: true, previousTitle: "Compare offers", note: archived.note });
  await counted("rename", "pin", "archive");

  await db.update(tables.chatStateCache).set({ value: sql`(${tables.chatStateCache.value}::jsonb || '{"state":"asks"}')::text` }).where(eq(tables.chatStateCache.keyPrefix, jobPrefix(f.memberId)));
  const asked = await change({ archived: true });
  assert.deepEqual([asked.archived, /until they answer/.test(asked.note)], [false, true], "a question of a scheduled run stays in sight");
  await counted("archive");

  const before = await readJob(f.memberId, job);
  for (const [input, reason] of [
    [{ action: "change_conversation" }, /Pass only conversation/],
    [{ action: "change_conversation", conversation: {} }, /Nothing changed/],
    [{ action: "change_conversation", conversation: { title: " \n " } }, /not empty/],
    [{ action: "change_conversation", conversation: { pinned: true }, name: "Chairs" }, /Pass only conversation/],
    [{ action: "change_conversation", conversation: { pinned: true, id: job } }, /./],
    [{ action: "update", name: "Ada", conversation: { pinned: false } }, /Use change_conversation/],
  ] as const) await assert.rejects(async () => tool.execute(input, ctx), reason, JSON.stringify(input));
  assert.deepEqual(await readJob(f.memberId, job), before);
  assert.deepEqual(await readJob(other.memberId, job).then(record => record && Object.keys(record).sort()), ["at", "service", "state", "taskId", "title"], "nobody else's");
  await events.none();
});

test("only a web conversation of the member's own can be renamed, pinned or archived in chat", async t => {
  const f = await slackWorkspace(t), other = await colleague(t, f), [job, task] = [randomUUID(), randomUUID()].map(id => id.replaceAll("-", "").slice(0, 24));
  assert.ok(isJobId(job) && isJobId(task));
  for (const { memberId } of [f, other]) await startJob(memberId, job!, { title: "Offers", service: null, taskId: null });
  const records = async () => [await readJob(f.memberId, job!), await readJob(other.memberId, job!)], before = await records();
  const input = { action: "change_conversation", conversation: { title: "Mine", pinned: true, archived: true } };
  const { user_settings: tool } = await evaluate(webChat(f));
  for (const [name, ctx] of [
    ["the main chat", webChat(f, webThreadId(f.memberId))],
    ["a goal", webChat(f, webThreadId(f.memberId, "goal-" + job))],
    ["a task without a conversation", webChat(f, webThreadId(f.memberId, task))],
    ["someone else's", webChat(f, webThreadId(other.memberId, job))],
    ["a Slack channel", f.makeContext("CROOM")],
    ...MEMBER_AUTHENTICATORS.filter(app => !["waka-web", "waka-slack", "waka-teams"].includes(app)).map(app => [app, webChat(f, undefined, app)] as const),
  ] as const) await assert.rejects(tool.execute(input, ctx), /Only a separate conversation in Setall's web chat .*Nothing changed/, name);

  const { ctx: run } = await scheduledToolsContext(f, "web", "personal");
  Object.assign(run.session.auth.current.attributes, { webThreadId: webThreadId(f.memberId, job) });
  assert.equal(await evaluate(run), null, "a scheduled run is not offered it");
  await assert.rejects(tool.execute(input, run), /only be used when the member asks/);
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await assert.rejects(tool.execute(input, webChat(f, webThreadId(f.memberId, job))), /verified internal chat/);
  assert.deepEqual(await records(), before);
});

test("default email team is readable and changeable only in a private chat when multiple teams have email", async t => {
  const f = await slackWorkspace(t);
  const secondOrgId = "org-email-" + f.orgId;
  await db.insert(tables.organization).values({ id: secondOrgId, name: "Second Email Team", slug: "second-email-" + f.orgId, createdAt: new Date() });
  await db.insert(tables.member).values({ id: "mem-email-" + f.memberId, organizationId: secondOrgId, userId: f.userId, role: "member", createdAt: new Date() });
  const saved = {
    WAKA_EMAIL_ADDRESS: process.env.WAKA_EMAIL_ADDRESS,
    WAKA_EMAIL_ORGS: process.env.WAKA_EMAIL_ORGS,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
  };
  t.after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, f.userId));
    await db.delete(tables.organization).where(eq(tables.organization.id, secondOrgId));
  });
  Object.assign(process.env, {
    WAKA_EMAIL_ADDRESS: "waka@example.test", WAKA_EMAIL_ORGS: "*",
    RESEND_API_KEY: "re_test_key", RESEND_WEBHOOK_SECRET: "whsec_test",
  });
  const ctx = webChat(f);
  const { user_settings: tool } = await evaluate(ctx);
  const before = await tool.execute({ action: "get" }, ctx);
  assert.equal(before.defaultEmailOrg, null);
  assert.equal(before.emailTeams.length, 2);

  const updated = await tool.execute({ action: "update", defaultEmailOrg: secondOrgId }, ctx);
  assert.equal(updated.settings.defaultEmailOrg, secondOrgId);
  const cleared = await tool.execute({ action: "update", defaultEmailOrg: null }, ctx);
  assert.equal(cleared.settings.defaultEmailOrg, null);

  await assert.rejects(tool.execute({ action: "update", defaultEmailOrg: "org-not-mine" }, ctx), /not available for email/);
  await assert.rejects(tool.execute({ action: "get", defaultEmailOrg: secondOrgId }, ctx), /Use update/);

  const shared = f.makeContext("CROOM");
  const sharedSettings = await tool.execute({ action: "get" }, shared);
  assert.equal("defaultEmailOrg" in sharedSettings, false);
  assert.equal("emailTeams" in sharedSettings, false);
  await assert.rejects(tool.execute({ action: "update", defaultEmailOrg: secondOrgId }, shared), /one-to-one/);
});
