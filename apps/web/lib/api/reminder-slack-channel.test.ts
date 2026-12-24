import { createReminder, db, ensureChat, requireRow, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";

import { dispatchDueReminders } from "../../agent/lib/scheduled-run";
import { slackWorkspace } from "../../agent/lib/slack-room-fixture";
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

test("a task for a channel is a team task that posts to the channel itself", async t => {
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
  const w = await setup(t);
  // The channel is public, so the member does not have to be in it.
  assert.ok(!w.room.members.includes("USENDER"));
  const { status, reminder } = await create(w, { channelId: "CPUBLIC" });
  assert.equal(status, 201);
  assert.deepEqual([reminder.channel, reminder.chatType, reminder.visibility, reminder.contextMode, reminder.mine], ["slack", "group", "org", "task", true]);
  const row = await saved(reminder.id);
  assert.deepEqual([row.chat?.platform, row.chat?.channelId, row.chat?.threadRootId], ["slack", "CPUBLIC", w.memberId]);

  const { reminderSender } = await import("../../agent/schedules/reminders");
  const slack = (await import("../../agent/channels/slack")).default;
  const sent: { channel: unknown; target: unknown; auth: ReturnType<typeof memberAuth> }[] = [];
  const to = (channel: unknown, target: unknown) => ({ send: async (_: string, { auth }: { auth: ReturnType<typeof memberAuth> }) => { sent.push({ channel, target, auth }); } });
  await dispatchDueReminders(reminderSender(to as never), row.nextRunAt!, { reminderIds: [reminder.id] });
  assert.equal(sent.length, 1);
  const [{ channel, target, auth }] = sent;
  assert.equal(channel, slack);
  assert.deepEqual(target, { channelId: "CPUBLIC" });
  const attributes = auth.attributes as Record<string, string>;
  assert.deepEqual([attributes.scheduledVisibility, attributes.scheduledContextMode, attributes.userId], ["org", "task", undefined]);

  const turn = { id: attributes.scheduledTurnId };
  const session = { id: randomUUID(), auth: { current: auth, initiator: auth }, turn };
  const container = new ContextContainer();
  container.set(SessionKey, session);
  const posts: unknown[] = [];
  const place = { channelId: "CPUBLIC", threadTs: "1.1", teamId: attributes.slackTeamId };
  const context = {
    session, slack: place, state: { ...place, installationTeamId: attributes.slackTeamId, postedInThread: true }, view: emptySessionView(),
    thread: { post: async (text: unknown) => { posts.push(text); return { id: "posted" }; } },
  };
  await contextStorage.run(container, () => Reflect.get(slack, "adapter")["content.completed"]({
    type: "content.completed", data: { partId: "reply", kind: "text", phase: "reply", value: "Sales are up." }, scope: { turnId: turn.id },
  }, context));
  assert.deepEqual(posts, ["Sales are up."]);
  assert.equal((await db.query.message.findFirst({ where: { id: attributes.scheduledSegmentId } }))?.status, "done");
});

test("a refused channel has its own code and saves nothing", async t => {
  const w = await setup(t);
  const { room, answers } = w;
  const initial = { ...room, members: [...room.members] };
  const limited = () => ({ ok: false, error: "ratelimited" });
  const refusals: [string, object, (() => void)?][] = [
    ["target_invalid", {}],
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
    [{ channelId: "CPRIVATE" }, "slack_channel_not_found"], [{ channelId: "COTHERTEAM" }, "slack_channel_not_found"], [{ channelId: undefined }, "target_invalid"],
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
  // A personal task cannot post to a channel, so it does not turn into one there.
  assert.deepEqual(await patch(w, personal.id, { visibility: "personal", instruction: "Report sales." }), { status: 400, error: "visibility_invalid" });
});
