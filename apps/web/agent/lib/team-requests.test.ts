import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { claimTeamRequestReminders, createTeamRequest, db, decideTeamRequest, listTeamRequests, reviewTeamRequest,
  tables, webThreadId, withdrawTeamRequest, type RequestActor } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { changeRequest } from "../../lib/api/team-requests";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { requestHistory } from "../../lib/team-request-notices";
import teamRequests from "../tools/team_requests";
import { slackWorkspace } from "./slack-room-fixture";
import { runTeamRequest, settleRequest } from "./team-request-run";
import { memberAuth } from "./whatsapp-auth";

const eve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const evaluate = eve("#dynamic/definition.js").dynamicEvaluate(teamRequests);
const draft = { title: "Sales", prompt: "Summarize sales", summary: "Check the past week", senderPlatform: "web" };

after(async () => { await db.$client.end(); });

async function fixture(t: TestContext) {
  const org = await makeTestOrg();
  const other = await makeTestOrg();
  const users: string[] = [];
  async function join(organizationId = org) {
    const userId = await makeTestUser();
    users.push(userId);
    await makeTestMember(organizationId, userId);
    return { userId, organizationId, memberId: `m-${organizationId}-${userId}` };
  }
  t.after(async () => { setSessionResolverForTests(); await dropTestOrgs([org, other]); await dropTestUsers(users); });
  return { sender: await join(), one: await join(), two: await join(), outsider: await join(other), join };
}

async function respond(actor: RequestActor, id: string, body: object, orgId = actor.organizationId) {
  setSessionResolverForTests(async () => actor.userId);
  return changeRequest(new Request("http://localhost", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), orgId, id, "respond");
}

async function history(actor: RequestActor) {
  return (await requestHistory()).getMessages(webThreadId(actor.memberId));
}

test("member tools send only a review notice, enforce specific and cross-team isolation and never run on decline", async t => {
  const { sender, one, two, outsider } = await fixture(t);
  const current = memberAuth("waka-web", { ...sender, orgId: sender.organizationId }, { webThreadId: webThreadId(sender.memberId) });
  const ctx = { session: { auth: { current } } };
  const tools = await evaluate(ctx);
  const sent = await tools.send_team_request.execute({ ...draft, recipients: [one.memberId, one.userId + "@test.waka.invalid"] }, ctx);
  assert.equal(sent.recipients, 1);
  assert.ok(sent.link.endsWith("/team-requests/" + sent.id));
  assert.equal((await history(one)).length, 1);
  assert.equal((await history(two)).length, 0);
  assert.equal((await tools.list_team_requests.execute({}, ctx))[0].counts.pending, 1);
  assert.equal((await reviewTeamRequest(one, sent.id))?.item.status, "pending");
  assert.equal(await reviewTeamRequest(two, sent.id), null);
  assert.equal(await reviewTeamRequest(outsider, sent.id), null);
  for (const actor of [two, outsider, sender]) assert.equal((await respond(actor, sent.id, { decision: "accept" })).status, 404);
  assert.equal((await respond(outsider, sent.id, { decision: "accept" }, sender.organizationId)).status, 404);
  const row = await db.query.teamRequestRecipient.findFirst({ where: { requestId: sent.id } });
  assert.ok(row);
  assert.equal(await runTeamRequest(row.id, async () => assert.fail()), false);
  assert.equal((await respond(one, sent.id, { decision: "decline" })).status, 200);
  assert.equal(await runTeamRequest(row.id, async () => assert.fail()), false);
  assert.equal((await listTeamRequests(sender))[0].counts.declined, 1);
  Object.assign(current.attributes, { scheduledOccurrenceId: "scheduled" });
  assert.equal(await evaluate(ctx), null);
  await assert.rejects(tools.list_team_requests.execute({}, ctx), /verified internal chat/);
});

test("all-team links include later members, isolate edits, dispatch once as the recipient and report once", async t => {
  const { sender, one, outsider, join } = await fixture(t);
  const { request } = await createTeamRequest(sender, { ...draft, recipients: "all" });
  const later = await join();
  assert.equal((await reviewTeamRequest(later, request.id))?.item.status, "pending");
  assert.equal(await reviewTeamRequest(outsider, request.id), null);
  const accept = () => respond(later, request.id, { decision: "accept", editedPrompt: "Only Tuesday" });
  const responses = await Promise.all([accept(), accept()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const { recipientId } = await responses.find(r => r.ok)!.json();
  const jobs: string[] = [];
  const run = () => runTeamRequest(recipientId, async job => {
    jobs.push(job.prompt);
    assert.equal(job.auth.principalId, later.userId);
    assert.equal(job.auth.attributes.memberId, later.memberId);
    assert.deepEqual(job.target, { threadId: webThreadId(later.memberId) });
  });
  await Promise.all([run(), run()]);
  assert.deepEqual(jobs, ["Only Tuesday"]);
  assert.equal((await reviewTeamRequest(one, request.id))?.item.prompt, draft.prompt);
  assert.doesNotMatch(JSON.stringify(await listTeamRequests(one)), /Only Tuesday/);
  await settleRequest(later, recipientId, "Sales rose 8%.", false);
  await settleRequest(later, recipientId, "Duplicate", false);
  assert.equal((await history(sender)).length, 1);
  const [seen] = await listTeamRequests(sender);
  assert.equal(seen.people.find(p => p.editedPrompt === "Only Tuesday")?.reportText, "Sales rose 8%.");
  assert.equal(seen.counts.reported, 1);
});

test("only a verified personal account can be promoted, sharing alone reports immediately without a turn", async t => {
  const { sender, one, two } = await fixture(t);
  const { request, recipients } = await createTeamRequest(sender, {
    ...draft, prompt: "", requestedConnectionProvider: "github", recipients: "all",
  });
  const accounts = await db.insert(tables.connection).values([one.memberId, two.memberId, null, one.memberId, one.memberId].map((owner, i) => ({
    ownerMemberId: owner, organizationId: one.organizationId, connectedByUserId: i === 3 ? two.userId : one.userId,
    provider: i === 4 ? "other" : "github", remoteUserId: owner ?? one.organizationId, accountLabel: "shop" + i,
    status: "active", connectedAccountId: "account", remoteProjectId: "project", providerConfigId: "config",
  }))).returning();
  assert.deepEqual((await reviewTeamRequest(one, request.id))?.accounts.map(a => a.id), [accounts[0].id]);
  for (const { id } of accounts.slice(1)) {
    assert.equal((await respond(one, request.id, { decision: "accept", sharedConnectionId: id })).status, 400);
  }
  const response = await respond(one, request.id, { decision: "accept", sharedConnectionId: accounts[0].id });
  assert.deepEqual(await response.json(), { status: "completed" });
  assert.equal((await db.query.connection.findFirst({ where: { id: accounts[0].id } }))?.ownerMemberId, null);
  assert.equal((await history(sender)).length, 1);
  assert.match((await history(sender))[0].text, /Shared a connection/);
  for (const row of recipients) assert.equal(await runTeamRequest(row.id, async () => assert.fail()), false);
  await respond(two, request.id, { decision: "accept" });
  assert.match((await history(sender))[1].text, /No connection/);
});

test("due reminders claim pending recipients once and withdrawal preserves accepted work", async t => {
  const { sender, one, two, join } = await fixture(t);
  const now = new Date("2040-02-03T12:00Z");
  const { request } = await createTeamRequest(sender, { ...draft, recipients: "all", dueAt: new Date(+now + 86400000) });
  const accepted = await decideTeamRequest(one, request.id, { decision: "accept" });
  const due = (await Promise.all([claimTeamRequestReminders(now), claimTeamRequestReminders(now)])).flat();
  assert.deepEqual(due.filter(d => d.requestId === request.id).map(d => d.memberId), [two.memberId]);
  await assert.rejects(withdrawTeamRequest(two, request.id), /not_found/);
  assert.deepEqual(await withdrawTeamRequest(sender, request.id), { continuing: 1, withdrawn: 1 });
  assert.equal((await reviewTeamRequest(two, request.id))?.item.status, "withdrawn");
  assert.equal((await respond(await join(), request.id, { decision: "accept" })).status, 409);
  let runs = 0;
  await runTeamRequest(accepted.recipient.id, async () => { runs++; });
  assert.equal(runs, 1);
});

test("Slack tool discovery and live calls reject unverified rooms and guests", async t => {
  const { makeContext, room } = await slackWorkspace(t);
  const ctx = makeContext("CPUBLIC");
  const tools = await evaluate(ctx);
  assert.ok(tools?.send_team_request);
  for (const flag of ["guest", "external", "unavailable", "senderGuest"] as const) {
    room[flag] = true;
    assert.equal(await evaluate(makeContext("CPUBLIC")), null);
    await assert.rejects(tools.list_team_requests.execute({}, ctx), /verified internal chat/);
    room[flag] = false;
  }
});

test("a linked full member receives a Slack review DM and runs in their own DM thread only after accepting", async t => {
  t.after(() => setSessionResolverForTests());
  const workspace = await slackWorkspace(t);
  const { orgId: organizationId, memberId, userId } = workspace;
  const senderId = await makeTestUser();
  await makeTestMember(organizationId, senderId);
  t.after(() => dropTestUsers([senderId]));
  const sender = { userId: senderId, orgId: organizationId, memberId: `m-${organizationId}-${senderId}` };
  const ctx = { session: { auth: { current: memberAuth("waka-web", sender, { webThreadId: webThreadId(sender.memberId) }) } } };
  const tools = await evaluate(ctx);
  const posts: URLSearchParams[] = [];
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname !== "/api/chat.postMessage") return original(input, init);
    posts.push(new URLSearchParams(String(init?.body)));
    return Response.json({ ok: true, channel: "DDIRECT", ts: "123.456" });
  });
  const sent = await tools.send_team_request.execute({ ...draft, recipients: [memberId] }, ctx);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].get("channel"), "USENDER");
  assert.ok(posts[0].get("blocks")?.includes(sent.link));
  const recipient = { organizationId, memberId, userId };
  const response = await respond(recipient, sent.id, { decision: "accept", runChannel: "slack_dm" });
  const { recipientId } = await response.json();
  let dispatched: Parameters<Parameters<typeof runTeamRequest>[1]>[0] | undefined;
  await runTeamRequest(recipientId, async job => { dispatched = job; });
  assert.equal(posts.length, 2);
  assert.equal(dispatched?.auth.authenticator, "waka-slack");
  assert.equal(dispatched?.auth.principalId, userId);
  assert.partialDeepStrictEqual(dispatched?.auth.attributes, { memberId, userId, slackUserId: "USENDER" });
  assert.deepEqual(dispatched?.target, { channelId: "DDIRECT", threadTs: "123.456" });
});
