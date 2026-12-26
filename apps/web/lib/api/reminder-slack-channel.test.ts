import { createReminder, db, ensureChat, requireRow, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";

import { dispatchDueReminders } from "../../agent/lib/scheduled-run";
import { captureSlackDms, slackWorkspace } from "../../agent/lib/slack-room-fixture";
import type { memberAuth } from "../../agent/lib/whatsapp-auth";
import { PATCH } from "../../app/api/orgs/[orgId]/reminders/[reminderId]/route";
import { POST } from "../../app/api/orgs/[orgId]/reminders/route";
import { setSessionResolverForTests } from "../auth/session-user";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { SessionKey } = requireEve("#context/keys.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");

after(async () => {
  setSessionResolverForTests(undefined);
  await db.$client.end();
});

type Workspace = Awaited<ReturnType<typeof setup>>;

/** A team whose member is the Slack user USENDER. `answers` replaces what Slack says to one operation. */
async function setup(t: TestContext, role: "member" | "admin" = "member") {
  const workspace = await slackWorkspace(t);
  await db.update(tables.member).set({ role }).where(eq(tables.member.id, workspace.memberId));
  const answers: Record<string, () => object> = {};
  const joins: string[] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1)!;
    if (answers[operation]) return Response.json(answers[operation]());
    if (operation !== "conversations.join") return fetch(input, init);
    joins.push(new URLSearchParams(String(init?.body)).get("channel")!);
    workspace.room.joined = true;
    return Response.json({ ok: true });
  });
  return { ...workspace, answers, joins };
}

const body = { title: "Digest", instruction: "Report sales.", schedule: { kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5, 6, 7] } };
const json = (method: string, value: object) => new Request("http://localhost/api", { method, body: JSON.stringify(value) });

async function create(w: Workspace, value: object) {
  setSessionResolverForTests(async () => w.userId);
  const response = await POST(json("POST", { ...body, platform: "slack", ...value }), { params: Promise.resolve({ orgId: w.orgId }) });
  return { status: response.status, ...await response.json() };
}

async function patch(w: Workspace, reminderId: string, value: object, userId: string = w.userId, orgId = w.orgId) {
  setSessionResolverForTests(async () => userId);
  const response = await PATCH(json("PATCH", value), { params: Promise.resolve({ orgId, reminderId }) });
  return { status: response.status, ...await response.json() };
}

const saved = (id: string) => db.query.reminder.findFirst({ where: { id }, with: { chat: true } }).then(requireRow);

/** Runs a task when it is due, and has Waka reply "Sales are up." in that run. */
async function run(t: TestContext, reminderId: string) {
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
  const { reminderSender } = await import("../../agent/schedules/reminders");
  const slack = (await import("../../agent/channels/slack")).default;
  const sent: { channel: unknown; target: unknown; auth: ReturnType<typeof memberAuth> }[] = [];
  const to = (channel: unknown, target: unknown) => ({ send: async (_: string, { auth }: { auth: ReturnType<typeof memberAuth> }) => { sent.push({ channel, target, auth }); } });
  await dispatchDueReminders(reminderSender(to as never), (await saved(reminderId)).nextRunAt!, { reminderIds: [reminderId] });
  assert.equal(sent.length, 1);
  const [{ channel, target, auth }] = sent;
  assert.equal(channel, slack);
  const attributes = auth.attributes as Record<string, string>;

  const turn = { id: attributes.scheduledTurnId };
  const session = { id: randomUUID(), auth: { current: auth, initiator: auth }, turn };
  const container = new ContextContainer();
  container.set(SessionKey, session);
  const posts: unknown[] = [];
  const place = { ...target as { channelId: string }, threadTs: "1.1", teamId: attributes.slackTeamId };
  const context = {
    session, slack: place, state: { ...place, installationTeamId: attributes.slackTeamId, postedInThread: true }, view: emptySessionView(),
    thread: { post: async (text: unknown) => { posts.push(text); return { id: "posted" }; } },
  };
  await contextStorage.run(container, () => Reflect.get(slack, "adapter")["content.completed"]({
    type: "content.completed", data: { partId: "reply", kind: "text", phase: "reply", value: "Sales are up." }, scope: { turnId: turn.id },
  }, context));
  assert.deepEqual(posts, ["Sales are up."]);
  assert.equal((await db.query.message.findFirst({ where: { id: attributes.scheduledSegmentId } }))?.status, "done");
  return { target, attributes };
}

test("a task for a channel is a team task that posts to the channel itself", async t => {
  const w = await setup(t);
  // The channel is public, so the member does not have to be in it.
  assert.ok(!w.room.members.includes("USENDER"));
  const { status, reminder } = await create(w, { channelId: "CPUBLIC" });
  assert.equal(status, 201);
  assert.deepEqual([reminder.channel, reminder.chatType, reminder.visibility, reminder.contextMode, reminder.mine], ["slack", "group", "org", "task", true]);
  const row = await saved(reminder.id);
  assert.deepEqual([row.chat?.platform, row.chat?.channelId, row.chat?.threadRootId], ["slack", "CPUBLIC", w.memberId]);

  const { target, attributes } = await run(t, reminder.id);
  assert.deepEqual(target, { channelId: "CPUBLIC" });
  assert.deepEqual([attributes.scheduledVisibility, attributes.scheduledContextMode, attributes.userId], ["org", "task", undefined]);
});

test("without a channel the task is personal and writes to the member's own DM, beginning with the report they have seen", async t => {
  const w = await setup(t);
  const slack = captureSlackDms(t);
  const report = "**Yesterday you sold $9,480**\n12% more than last Wednesday";
  const { status, reminder, firstResultSent } = await create(w, { firstResult: report });
  assert.deepEqual([status, firstResultSent], [201, true]);
  assert.deepEqual([reminder.channel, reminder.chatType, reminder.visibility, reminder.contextMode, reminder.mine], ["slack", "p2p", "personal", "task", true]);
  assert.deepEqual(slack, [["open", "USENDER"], ["post", "DCREATOR", report]]);
  const row = await saved(reminder.id);
  assert.deepEqual([row.chat?.platform, row.chat?.channelId, row.chat?.threadRootId], ["slack", "DCREATOR", w.memberId]);

  // Not in a thread of the first message: every run is a new one in the DM.
  const { target, attributes } = await run(t, reminder.id);
  assert.deepEqual(target, { channelId: "DCREATOR" });
  assert.deepEqual([attributes.scheduledVisibility, attributes.scheduledContextMode, attributes.userId], ["personal", "task", w.userId]);

  slack.length = 0;
  assert.equal("firstResultSent" in await create(w, {}), false);
  assert.deepEqual(slack, [["open", "USENDER"]]);
});

test("without im:write the task's title opens a DM that Waka does not know yet, once", async t => {
  const w = await setup(t);
  const slack = captureSlackDms(t, false);
  const { status, firstResultSent, reminder } = await create(w, { title: "Sales *today*", firstResult: "Sales are up." });
  assert.deepEqual([status, firstResultSent], [201, true]);
  assert.deepEqual(slack, [["open", "USENDER"], ["post", "USENDER", "**Automation “Sales \\*today\\*”**"], ["post", "DCREATOR", "Sales are up."]]);
  assert.equal((await saved(reminder.id)).chat?.channelId, "DCREATOR");
  slack.length = 0;
  assert.equal((await create(w, {})).status, 201);
  assert.deepEqual(slack, [["open", "USENDER"]]);

  // The DM belongs to someone else by now, so the task that moves opens the member's own again, in their language.
  w.room.peer = "USOMEONE";
  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, w.userId));
  const { reminder: { id } } = await create(w, { platform: "web" });
  slack.length = 0;
  assert.equal((await patch(w, id, { platform: "slack", title: "Renamed" })).status, 200);
  assert.deepEqual(slack, [["open", "USENDER"], ["post", "USENDER", "**自动任务「Renamed」**"]]);
});

test("a task for the DM is saved only when Waka can write there, and stays when the first report did not arrive", async t => {
  const w = await setup(t);
  const { answers } = w;
  const count = () => db.$count(tables.reminder, eq(tables.reminder.organizationId, w.orgId));
  answers["conversations.open"] = () => ({ ok: true, channel: { id: "DCREATOR" } });
  const refusals: [string, object, (() => void)?][] = [
    ["visibility_invalid", { visibility: "org" }],
    ["context_mode_invalid", { contextMode: "conversation" }],
    ["target_invalid", { chatId: "another" }],
    ["first_result_invalid", { firstResult: " " }],
    ["first_result_invalid", { firstResult: "x".repeat(4001) }],
    ["first_result_invalid", { firstResult: "Sales", channelId: "CPUBLIC" }],
    ["first_result_invalid", { firstResult: "Sales", platform: "web" }],
    ["slack_unavailable", {}, () => {
      answers["conversations.open"] = () => ({ ok: false, error: "missing_scope" });
      answers["chat.postMessage"] = () => ({ ok: false, error: "messages_tab_disabled" });
    }],
    ["slack_unavailable", {}, () => { answers["conversations.open"] = () => ({ ok: false, error: "ratelimited" }); }],
    ["slack_member_unavailable", {}, () => { answers["users.lookupByEmail"] = () => ({ ok: false, error: "users_not_found" }); }],
  ];
  for (const [error, value, arrange] of refusals) {
    arrange?.();
    assert.deepEqual(await create(w, value), { status: 400, error }, error + " " + JSON.stringify(value).slice(0, 80));
  }
  assert.equal(await count(), 0);

  delete answers["users.lookupByEmail"];
  answers["conversations.open"] = () => ({ ok: true, channel: { id: "DCREATOR" } });
  answers["chat.postMessage"] = () => ({ ok: false, error: "messages_tab_disabled" });
  const { status, firstResultSent, reminder } = await create(w, { firstResult: "Sales" });
  assert.deepEqual([status, firstResultSent, reminder.status], [201, false, "active"]);
  assert.equal(await count(), 1);
});

test("a refused channel has its own code and saves nothing", async t => {
  const w = await setup(t);
  const { room, answers } = w;
  const initial = { ...room, members: [...room.members] };
  const limited = () => ({ ok: false, error: "ratelimited" });
  const refusals: [string, object, (() => void)?][] = [
    ["target_invalid", { channelId: null }],
    ["target_invalid", { channelId: "DUSENDER" }],
    ["target_invalid", { channelId: "#partners" }],
    ["target_invalid", { channelId: "CPUBLIC", chatId: "another" }],
    ["visibility_invalid", { channelId: "CPUBLIC", visibility: "personal" }],
    ["context_mode_invalid", { channelId: "CPUBLIC", contextMode: "conversation" }],
    // A private channel the member is not in looks like one of another team.
    ["slack_channel_not_found", { channelId: "COTHERTEAM" }],
    ["slack_channel_not_found", { channelId: "CPRIVATE" }],
    ["slack_channel_not_found", { channelId: "GROUPDM" }],
    ["slack_channel_not_joined", { channelId: "CPUBLIC" }, () => { room.joined = false; }],
    ["slack_channel_archived", { channelId: "CPUBLIC" }, () => { room.archived = true; }],
    ["slack_channel_archived", { channelId: "CPUBLIC" }, () => Object.assign(room, { archived: true, joined: false })],
    ["slack_channel_guests", { channelId: "CPUBLIC" }, () => { room.guest = true; }],
    ["slack_channel_guests", { channelId: "CPRIVATE" }, () => { room.guest = true; room.members.push("USENDER"); }],
    ["slack_channel_not_found", { channelId: "CPRIVATE" }, () => { room.guest = true; }],
    ["slack_channel_external", { channelId: "CPUBLIC" }, () => { room.external = true; room.members.push("USENDER"); }],
    ["slack_channel_external", { channelId: "CPUBLIC" }, () => Object.assign(room, { external: true, joined: false })],
    ["slack_channel_not_found", { channelId: "CPRIVATE" }, () => { room.external = true; }],
    // A limit on any lookup says nothing about the member or the channel.
    ["slack_unavailable", { channelId: "CPUBLIC" }, () => { answers["users.lookupByEmail"] = limited; }],
    ["slack_unavailable", { channelId: "CPUBLIC" }, () => { answers["conversations.info"] = limited; }],
    ["slack_unavailable", { channelId: "CPUBLIC" }, () => { answers["conversations.members"] = limited; }],
    ["slack_member_unavailable", { channelId: "CPUBLIC" }, () => { answers["users.lookupByEmail"] = () => ({ ok: false, error: "users_not_found" }); }],
  ];
  for (const [error, value, arrange] of refusals) {
    Object.assign(room, initial, { members: [...initial.members] });
    for (const operation of Object.keys(answers)) delete answers[operation];
    arrange?.();
    assert.deepEqual(await create(w, value), { status: 400, error }, error + " " + JSON.stringify(value));
  }
  Object.assign(room, initial, { members: [...initial.members, "USENDER"] });
  for (const operation of Object.keys(answers)) delete answers[operation];
  const { email } = (await db.query.user.findFirst({ where: { id: w.userId } }))!;
  const [{ slackTeamId }] = await db.select().from(tables.slackConnection).where(eq(tables.slackConnection.organizationId, w.orgId));
  answers["users.lookupByEmail"] = () => ({ ok: true, user: { id: "USENDER", team_id: slackTeamId, is_restricted: true, profile: { email } } });
  assert.equal((await create(w, { channelId: "CPRIVATE" })).error, "slack_member_unavailable", "a guest");
  delete answers["users.lookupByEmail"];
  await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, w.userId));
  assert.equal((await create(w, { channelId: "CPRIVATE" })).error, "slack_member_unavailable", "an address nobody confirmed");
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, w.userId));
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, w.orgId)), 0);
  assert.deepEqual(w.joins, []);
  assert.equal((await create(w, { channelId: "CPRIVATE" })).status, 201);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, w.orgId));
  assert.equal((await create(w, { channelId: "CPRIVATE" })).error, "slack_not_connected");
});

test("an admin's choice brings Waka into a public channel, never into a shared one", async t => {
  const w = await setup(t, "admin");
  Object.assign(w.room, { joined: false, external: true });
  assert.equal((await create(w, { channelId: "CPUBLIC" })).error, "slack_channel_external");
  assert.deepEqual(w.joins, []);
  w.room.external = false;
  for (const [answer, error] of [["missing_scope", "slack_missing_scope"], ["method_not_supported_for_channel_type", "slack_channel_join_failed"]]) {
    w.answers["conversations.join"] = () => ({ ok: false, error: answer });
    assert.equal((await create(w, { channelId: "CPUBLIC" })).error, error);
  }
  delete w.answers["conversations.join"];
  assert.equal((await create(w, { channelId: "CPUBLIC" })).status, 201);
  assert.deepEqual(w.joins, ["CPUBLIC"]);
});

test("only its creator can move a task to a channel, which makes it a team task", async t => {
  const w = await setup(t);
  const [admin, outsider, otherOrg] = [await makeTestUser(), await makeTestUser(), await makeTestOrg()];
  t.after(async () => { await dropTestOrgs([otherOrg]); await dropTestUsers([admin, outsider]); });
  await makeTestMember(w.orgId, admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  await makeTestMember(otherOrg, outsider);
  const chat = await ensureChat({ organizationId: w.orgId, platform: "web", channelId: webThreadId(w.memberId), threadRootId: w.memberId, chatType: "p2p" });
  const add = (visibility: "org" | "personal") => createReminder({
    organizationId: w.orgId, createdByUserId: w.userId, chatId: chat.id, visibility, contextMode: visibility === "personal" ? "conversation" : undefined,
    title: "Digest", instruction: "Report sales.", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  const channel = { platform: "slack", channelId: "CPUBLIC" };
  const [personal, team] = [await add("personal"), await add("org")];

  assert.deepEqual(await patch(w, personal.id, channel, admin), { status: 404, error: "not_found" });
  assert.deepEqual(await patch(w, team.id, channel, admin), { status: 403, error: "forbidden" });
  assert.deepEqual(await patch(w, team.id, { ...channel, status: "paused" }, admin), { status: 403, error: "forbidden" });
  assert.deepEqual(await patch(w, team.id, channel, outsider, otherOrg), { status: 404, error: "not_found" });
  for (const [value, error] of [
    [{ visibility: "personal" }, "visibility_invalid"], [{ contextMode: "conversation" }, "context_mode_invalid"], [{ chatId: chat.id }, "target_invalid"],
    [{ channelId: "CPRIVATE" }, "slack_channel_not_found"], [{ channelId: "COTHERTEAM" }, "slack_channel_not_found"], [{ channelId: null }, "target_invalid"],
  ] as const) assert.deepEqual(await patch(w, personal.id, { ...channel, title: "Moved", ...value }), { status: 400, error });
  for (const task of [personal, team]) {
    const { chatId, title, visibility } = await saved(task.id);
    assert.deepEqual([chatId, title, visibility], [chat.id, "Digest", task.visibility], "a refused move changes nothing");
  }

  const moved = await patch(w, personal.id, { ...channel, title: "Daily digest" });
  assert.equal(moved.status, 200);
  assert.deepEqual([moved.reminder.channel, moved.reminder.visibility, moved.reminder.contextMode, moved.reminder.title], ["slack", "org", "task", "Daily digest"]);
  const row = await saved(personal.id);
  assert.deepEqual([row.chat?.channelId, row.chat?.threadRootId, row.contextMode], ["CPUBLIC", w.memberId, "task"]);
  w.room.members.push("USENDER");
  assert.equal((await patch(w, personal.id, { ...channel, channelId: "CPRIVATE" })).status, 200);
  assert.equal((await saved(personal.id)).chat?.channelId, "CPRIVATE");
  // A personal task cannot post to a channel, so it does not turn into one there. Nor does what a channel reads move to a DM.
  assert.deepEqual(await patch(w, personal.id, { visibility: "personal", instruction: "Report sales." }), { status: 400, error: "visibility_invalid" });
  assert.deepEqual(await patch(w, personal.id, { platform: "slack", instruction: "Report sales." }), { status: 400, error: "visibility_invalid" });
});

test("a member moves a task from Web chat to their own DM, and nobody else can", async t => {
  const w = await setup(t);
  captureSlackDms(t);
  const admin = await makeTestUser();
  t.after(() => dropTestUsers([admin]));
  await makeTestMember(w.orgId, admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  const { reminder: { id } } = await create(w, { platform: "web" });
  assert.equal((await saved(id)).contextMode, "conversation");
  const dm = { platform: "slack" };
  assert.deepEqual(await patch(w, id, dm, admin), { status: 404, error: "not_found" });
  assert.deepEqual(await patch(w, id, { ...dm, visibility: "org" }), { status: 400, error: "visibility_invalid" });
  assert.deepEqual(await patch(w, id, { ...dm, contextMode: "conversation" }), { status: 400, error: "context_mode_invalid" });
  const { status, reminder } = await patch(w, id, dm);
  assert.deepEqual([status, reminder.channel, reminder.visibility, reminder.contextMode], [200, "slack", "personal", "task"]);
  assert.deepEqual((await run(t, id)).target, { channelId: "DCREATOR" });
});
