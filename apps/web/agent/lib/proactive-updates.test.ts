import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { db, publishDoc, routineStates, setRoutineStatus, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { coverQuestion, handleSlackActivity } from "./slack-cover";
import { slackWorkspace } from "./slack-room-fixture";
import { checkWorkspaceRoutines, routineReplyHistory } from "./system-routines";
import { recordWorkspaceActivity } from "./workspace-activity";

after(() => db.$client.end());

test("only the directly preceding Waka suggestion is supplied as assistant context", () => {
  const notice = { id: "routine:one", author: { isMe: true }, text: "When should this run?" };
  const response = { id: "two", author: { isMe: false }, text: "On Fridays" };
  assert.deepEqual(routineReplyHistory([notice, response], response.id), [
    { role: "assistant", id: notice.id, text: notice.text },
  ]);
  assert.equal(routineReplyHistory([notice, response], "later"), undefined);
  assert.equal(routineReplyHistory([{ ...notice, author: response.author }], response.id), undefined);
});

test("a due slot delivers once, checked work stays quiet and manual pause survives the next message", async t => {
  const orgId = await makeTestOrg(), userId = await makeTestUser(), member = randomUUID();
  await db.insert(tables.member).values({ id: member, userId, organizationId: orgId, role: "admin" });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, orgId));
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });
  const now = new Date("2026-05-08T15:02:00Z");
  const start = new Date("2026-05-04T10:00:00Z");
  await db.update(tables.organization).set({ createdAt: start }).where(eq(tables.organization.id, orgId));
  const [doc] = await db.insert(tables.doc).values({ organizationId: orgId, title: "Sales rollup" }).returning();
  await db.insert(tables.docVersion).values([1, 2].map(number => ({
    docId: doc.id, number, size: 20, sha256: "data", sourceSha256: "source", createdAt: new Date("2026-05-06T14:30:00Z"),
  })));
  const [task] = await db.insert(tables.reminder).values({
    organizationId: orgId, createdByUserId: userId, title: "Stock check", instruction: "hidden instruction",
    kind: "once", localStart: start, timeZone: "UTC", visibility: "org",
  }).returning();
  await db.insert(tables.reminderOccurrence).values({ reminderId: task.id, status: "failed", scheduledAt: new Date("2026-05-08T09:00:00Z") });
  await recordWorkspaceActivity(orgId, new Date("2026-05-07T10:00:00Z"));
  const results: string[] = [];
  const deliver = async (id: string, _key: string, body: string) => {
    assert.equal(id, webThreadId(member));
    results.push(body);
  };
  await Promise.all([checkWorkspaceRoutines(orgId, deliver, now), checkWorkspaceRoutines(orgId, deliver, now)]);
  assert.equal(results.length, 2);
  assert.match(results.join(" "), /Stock check/);
  assert.match(results.join(" "), /Sales rollup.*\?/);
  assert.doesNotMatch(results.join(" "), /hidden instruction/);
  const rows = await routineStates(orgId);
  const discovery = rows.find(row => row.kind === "workflow_discovery")!;
  assert.equal(discovery.proposalCount, 1);
  assert.equal(discovery.nextRunAt?.toISOString(), "2026-05-14T09:00:00.000Z");
  await checkWorkspaceRoutines(orgId, deliver, new Date("2026-05-09T09:05Z"));
  assert.equal((await routineStates(orgId)).find(row => row.kind === "heartbeat")?.lastSkipReason, "no_new_messages");
  await checkWorkspaceRoutines(orgId, deliver, new Date("2026-06-01T09:05Z"));
  assert.ok((await routineStates(orgId)).every(row => row.lastSkipReason === "free_21d_quiet"));
  await setRoutineStatus(orgId, "heartbeat", userId, null);
  await checkWorkspaceRoutines(orgId, deliver, new Date("2026-09-01T09:05Z"));
  assert.equal((await routineStates(orgId)).find(row => row.kind === "workflow_discovery")?.pauseReason, "free_84d_quiet");
  await recordWorkspaceActivity(orgId, new Date("2026-09-02T08:00Z"));
  const resumed = await routineStates(orgId);
  assert.equal(resumed.find(row => row.kind === "heartbeat")?.status, "paused");
  assert.equal(resumed.find(row => row.kind === "workflow_discovery")?.status, "active");
  assert.equal(results.length, 2);
});

test("a quiet Slack installation pauses both schedules together and allows independent resume", async t => {
  const { orgId, userId } = await slackWorkspace(t);
  const now = new Date();
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, userId));
  await db.update(tables.slackConnection).set({ createdAt: new Date(now.getTime() - 5 * 86_400_000) })
    .where(eq(tables.slackConnection.organizationId, orgId));
  await setRoutineStatus(orgId, "workflow_discovery", null, new Date(now.getTime() + 10 * 86_400_000));
  const never = async () => { throw new Error("unexpected delivery"); };
  await checkWorkspaceRoutines(orgId, never, now);
  const rows = await routineStates(orgId);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.status === "auto_paused" && row.pauseReason === "small_workspace_quiet"));
  await setRoutineStatus(orgId, "heartbeat", null, new Date(now.getTime() + 60_000));
  await checkWorkspaceRoutines(orgId, never, new Date(now.getTime() + 120_000));
  await checkWorkspaceRoutines(orgId, never, new Date(now.getTime() + 86_400_000));
  const resumed = await routineStates(orgId);
  assert.equal(resumed.find(row => row.kind === "heartbeat")?.status, "active");
  assert.equal(resumed.find(row => row.kind === "workflow_discovery")?.status, "auto_paused");
});

test("cover only accepts a lookup directed to one person, never a decision or approval", () => {
  for (const message of ["<@UOOO> Can you approve?", "<@UOOO> What should we choose?", "<@UOOO> What do you think?",
    "<@UOOO> Where can I get your approval?", "<@UOOO> 你觉得选哪个？", "<@UOOO> <@UOTHER> Where is the plan?", "Where is the plan?"]) {
    assert.equal(coverQuestion(message), undefined);
  }
  assert.equal(coverQuestion("<@UOOO> Where is the handbook?")?.target, "UOOO");
});

test("Slack cover checks live audience, cites a team Doc and privately recaps once on return", async t => {
  const { orgId, makeContext, userId } = await slackWorkspace(t);
  const slackId = makeContext("CSALES").channel.metadata.teamId;
  const app = (await slackConnectionForTeam(slackId, true))!;
  const posts: { channel: string; text: string; thread_ts?: string }[] = [];
  let external = false, away = true;
  const prior = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return prior(input, init);
    const fields = new URLSearchParams(String(init?.body));
    const user = fields.get("user");
    switch (url.pathname.split("/").at(-1)) {
      case "users.info": return Response.json({ ok: true, user: { id: user, team_id: slackId, is_restricted: false,
        profile: { email: user === "USENDER" ? userId + "@example.test" : "other@example.test", status_text: away && user === "UAWAY" ? "PTO" : "" } } });
      case "conversations.info": return Response.json({ ok: true, channel: {
        id: "CSALES", is_channel: true, is_private: false, is_shared: external, is_member: true,
      } });
      case "conversations.members": return Response.json({ ok: true, members: ["UBOT", "USENDER", "UAWAY"] });
      case "chat.postMessage":
        posts.push({ channel: fields.get("channel")!, text: fields.get("text")!, thread_ts: fields.get("thread_ts") ?? undefined });
        return Response.json({ ok: true, channel: fields.get("channel"), ts: "1700000001.123456" });
      default: throw new Error("Unexpected call");
    }
  });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, "openwaka:activity"), eq(tables.chatStateCache.cacheKey, orgId)));
  });
  const { doc } = await publishDoc({ actor: { organizationId: orgId, userId }, title: "Sales handbook",
    bytes: Buffer.from("<html><body><p hidden>Secret deadline</p><p>The deadline is Friday.</p></body></html>"),
    source: Buffer.from("team handbook"), assets: [], blobs: workspaceBlobStore() });
  const event = { type: "message", channel: "CSALES", user: "USENDER", ts: "1700000000.123456", text: "<@UAWAY> Where is the Sales handbook?" };
  await handleSlackActivity(app, event);
  assert.equal(posts.length, 0);
  await db.update(tables.organization).set({ coverOutOfOffice: true }).where(eq(tables.organization.id, orgId));
  external = true;
  await handleSlackActivity(app, event);
  external = false;
  await handleSlackActivity(app, { ...event, text: "<@UAWAY> What is your decision on the Sales handbook?" });
  await handleSlackActivity(app, { ...event, text: "<@UAWAY> Where is the unknown Doc?" });
  assert.equal(posts.length, 0);
  await handleSlackActivity(app, event);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].text.includes("/p/" + doc.id));
  assert.match(posts[0].text, /Covering while they're out/);
  assert.match(posts[0].text, /can’t approve requests or make decisions/);
  assert.equal(posts[0].thread_ts, event.ts);
  await handleSlackActivity(app, { ...event, ts: "1700000002.123456", text: "<@UAWAY> What is the deadline in the Sales handbook?" });
  assert.match(posts[1].text, /The deadline is Friday/);
  assert.doesNotMatch(posts[1].text, /Secret/);
  assert.match(posts[1].text, /version=1/);
  const back = { ...event, user: "UAWAY", text: "Hello", ts: "1700000005.123456" };
  await handleSlackActivity(app, back);
  assert.equal(posts.length, 2);
  away = false;
  await Promise.all([handleSlackActivity(app, back), handleSlackActivity(app, back)]);
  assert.equal(posts.length, 3);
  assert.equal(posts[2].channel, "UAWAY");
  assert.match(posts[2].text, /CSALES\/p1700000000123456/);
});
