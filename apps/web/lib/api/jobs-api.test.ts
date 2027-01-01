import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { inspect } from "node:util";
import { createReminder, db, ensureChat, eveMemoryObjectKey, LocalDirObjectStore, retryPrivateStorageCleanup, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, seedWebConversation, webConversation } from "@waka/db/testing";
import type { Job, JobDetail, JobList, JobSearch } from "@waka/protocol/api";
import { clickMessage, promptAnswers, WEB_CHAT_INTRO } from "@waka/protocol/web-chat";
import { eq } from "drizzle-orm";

import { slackRoomFixture } from "../../agent/lib/slack-room-fixture";
import { teamsDestination } from "../../agent/lib/teams-scheduled";
import { loadWebChannel } from "../../agent/lib/web-channel-fixture";
import { GET as list } from "../../app/api/orgs/[orgId]/jobs/route";
import { DELETE as remove, GET as detail, PATCH as change } from "../../app/api/orgs/[orgId]/jobs/[jobId]/route";
import { POST as search } from "../../app/api/orgs/[orgId]/jobs/search/route";
import { POST as createTask } from "../../app/api/orgs/[orgId]/reminders/route";
import { GET as readTask } from "../../app/api/orgs/[orgId]/reminders/[reminderId]/route";
import { GET as readGoal } from "../../app/api/orgs/[orgId]/goals/[goalId]/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { searchMessages } from "../job-search";
import { linkJobTask, markJobOpened, readJob, startJob, trackJob, trackReply } from "../jobs";
import { workspaceBlobStore } from "./blob-runtime";
import { changeJob } from "./jobs-api";

after(async () => {
  setSessionResolverForTests();
  await db.$client.end();
});

type Person = { organizationId: string; userId: string; memberId: string };
/** `kept` is a result that its destination refused. */
type Run = { ago: number; text?: string; files?: string[]; status?: "done" | "failed" | "unknown"; error?: string; kept?: string };
type TaskInput = Partial<typeof tables.reminder.$inferInsert> & { to?: { platform: "web" | "slack" | "teams" | "telegram"; channelId: string; group?: true }; runs?: Run[] };

const DAY = 86_400_000;
const newId = () => randomUUID().replaceAll("-", "").slice(0, 24);

async function team(t: TestContext) {
  const orgId = await makeTestOrg(), userIds: string[] = [];
  // A reply precedes the end of its run, regardless of how long the fixture writes take.
  const now = Date.now();
  const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000);
  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers(userIds);
  });
  async function join(name: string, role = "member"): Promise<Person> {
    const userId = await makeTestUser(), memberId = `m-${orgId}-${userId}`;
    userIds.push(userId);
    await makeTestMember(orgId, userId);
    await db.update(tables.user).set({ name, emailVerified: true }).where(eq(tables.user.id, userId));
    await db.update(tables.member).set({ role }).where(eq(tables.member.id, memberId));
    return { organizationId: orgId, userId, memberId };
  }
  async function job({ memberId }: Person, title: string, service: string | null = null) {
    const id = newId();
    await startJob(memberId, id, { title, service, taskId: null });
    return id;
  }
  /** A task from yesterday that delivers to its creator's own web chat unless `to` says otherwise, with its runs. */
  async function task(owner: Person, { to = { platform: "web", channelId: webThreadId(owner.memberId) }, runs = [], ...over }: TaskInput = {}) {
    const { platform, channelId } = to;
    const chat = await ensureChat({ organizationId: orgId, platform, channelId, threadRootId: owner.memberId, chatType: to.group ? "group" : "p2p" });
    const created = await createReminder({
      organizationId: orgId, createdByUserId: owner.userId, chatId: chat.id, title: "Task", instruction: "Do it.",
      visibility: over.visibility === "org" ? "org" : "personal", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
    });
    const [row] = await db.update(tables.reminder).set({ createdAt: new Date(Date.now() - DAY), ...over }).where(eq(tables.reminder.id, created.id)).returning();
    for (const { ago, text, files = [], status = "done", error, kept } of runs) {
      const at = minutesAgo(ago), turnId = randomUUID(), base = { turnId, organizationId: orgId, chatId: chat.id, createdAt: at };
      const trigger = { reminderId: row!.id, title: row!.title, instruction: row!.instruction, scheduledAt: at.toISOString(), timeZone: "UTC", visibility: row!.visibility };
      const parts = [
        ...(text === undefined ? [] : [{ type: "tool-post_message" as const, toolCallId: "post", state: "output-available" as const, input: { text }, output: { ok: true } }]),
        ...files.map((filename) => ({ type: "tool-send_file" as const, toolCallId: filename, state: "output-available" as const, input: {}, output: { filename } })),
        ...(kept === undefined ? [] : [{ type: "data-refused-result" as const, data: { text: kept } }]),
      ];
      await db.insert(tables.message).values({ ...base, id: turnId, role: "user", parts: kept === undefined ? [] : [{ type: "data-scheduled-trigger", data: trigger }] });
      await db.insert(tables.message).values({ ...base, id: randomUUID(), role: "assistant", parts, status, error, finishedAt: status === "unknown" ? null : at });
      await db.insert(tables.reminderOccurrence).values({ reminderId: row!.id, scheduledAt: at, executedAt: at, status: "executed", messageId: turnId });
    }
    return row!;
  }
  const params = { params: Promise.resolve({ orgId }) };
  const as = ({ userId }: Pick<Person, "userId">) => setSessionResolverForTests(async () => userId);
  const body = async <Body,>(response: Response) => ({ status: response.status, body: await response.json() as Body });
  const get = new Request("http://localhost");
  return {
    orgId, join, job, task, minutesAgo,
    list: async (who: Person, query = "") => { as(who); return (await body<JobList>(await list(new Request("http://localhost" + query), params))).body; },
    /** `input` is sent as it is when it is a string. */
    ask: async (who: Pick<Person, "userId">, input: unknown) => {
      as(who);
      const request = new Request("http://localhost", { method: "POST", body: typeof input === "string" ? input : JSON.stringify(input) });
      return body<JobSearch & { error?: string }>(await search(request, params));
    },
    search(who: Person, text: string) { return this.ask(who, { q: text }); },
    /** As clients do that were installed before the route for it. */
    searchByAddress: async (who: Person, text: string) => {
      as(who);
      return body<JobSearch>(await list(new Request("http://localhost?" + new URLSearchParams({ q: text })), params));
    },
    /** `input` is sent as it is when it is a string. */
    change: async (who: Person, jobId: string, input: unknown) => {
      as(who);
      const request = new Request("http://localhost", { method: "PATCH", body: typeof input === "string" ? input : JSON.stringify(input) });
      return body<Job & { error?: string }>(await change(request, { params: Promise.resolve({ orgId, jobId }) }));
    },
    detail: async (who: Person, jobId: string) => { as(who); return body<JobDetail>(await detail(get, { params: Promise.resolve({ orgId, jobId }) })); },
    remove: async (who: Person, jobId: string) => { as(who); return (await remove(new Request(get, { method: "DELETE" }), { params: Promise.resolve({ orgId, jobId }) })).status; },
    console: async (who: Person, reminderId: string) => {
      as(who);
      return (await body<{ reminder: { runs: { messages: string[]; job?: string }[] } }>(await readTask(get, { params: Promise.resolve({ orgId, reminderId }) }))).body.reminder;
    },
    create: async (who: Person, input: object) => {
      as(who);
      const request = new Request("http://localhost", { method: "POST", body: JSON.stringify({
        title: "Digest", instruction: "Report sales.", schedule: { kind: "weekly", time: "09:00", weekdays: [1] }, ...input }) });
      return body<{ error?: string; reminder?: { id: string } }>(await createTask(request, params));
    },
  };
}

const slack = (channelId: string) => ({ platform: "slack" as const, channelId, group: true as const });
const teams = (teamsConversationId: string) => ({ platform: "teams" as const, group: true as const, channelId: teamsDestination({
  teamsConnectionId: "c", teamsTenantId: "t", teamsUserId: "u", teamsAadObjectId: "a", teamsConversationType: "channel", teamsConversationId, teamsReplyToId: "",
}, true)!.channelId });
const taskOf = (id: string) => db.query.reminder.findFirst({ where: { id }, with: { chat: true } });
/** A message in the member's conversation about a job, by Waka unless `member`. */
const say = ({ memberId }: Person, jobId: string | undefined, text: string, { id = randomUUID() as string, member = false, expiresAt = null as Date | null, dateSent = new Date() } = {}) =>
  db.insert(tables.chatStateLists).values({
    keyPrefix: "web", listKey: "msg-history:" + webThreadId(memberId, jobId), expiresAt,
    value: JSON.stringify({ id, text, author: { isMe: !member }, metadata: { dateSent } }),
  });

test("each thing is listed once: the member's own, and what teammates share", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin");
  t.mock.method(globalThis, "fetch", async () => { throw new Error("The list asked another service."); });
  const { room } = await slackRoomFixture(t, w.orgId, { USENDER: `${ana.userId}@test.waka.invalid`, UOTHER: `${ben.userId}@test.waka.invalid` });
  const answer = globalThis.fetch, asked: string[] = [];
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    asked.push(`${String(input instanceof Request ? input.url : input).split("/").at(-1)} ${new URLSearchParams(String(init?.body)).get("channel")}`);
    return answer(input, init);
  });
  room.name = "sales";
  const talk = await w.job(ana, "Compare offers", "gmail"), watch = await w.job(ana, "Stock watch");
  const linked = await w.task(ana, { title: "Check stock", visibility: "org", to: slack("CSALES") });
  await linkJobTask(webThreadId(ana.memberId, watch), linked.id);
  // Its results go to the conversation of a job that another task runs.
  const extra = await w.task(ana, { to: { platform: "web", channelId: webThreadId(ana.memberId, watch) } });
  const own = await w.task(ana, { title: "Own", to: { platform: "slack", channelId: "DANA" } });
  const paused = await w.task(ana, { title: "Paused", visibility: "org", status: "paused", to: slack("CPRIVATE") });
  const deals = await w.task(ana, { visibility: "org", to: teams("19:deals") }), layoffs = await w.task(ana, { visibility: "org", to: teams("19:layoffs") });
  const goal = await w.task(ana, { capMicros: BigInt(1_000), kind: "once", localStart: new Date(), minuteOfDay: null, weekdays: [], contextMode: "conversation" });
  const memory = await w.task(ana, { executionMode: "memory", visibility: "org", createdByUserId: null, contextMode: null, to: slack("CMEMORY") });
  for (const status of ["completed", "cancelled"]) await w.task(ana, { status, visibility: "org" });
  const shared = await w.task(ben, { title: "Shared", visibility: "org", contextMode: "task", to: slack("CSALES:1.2") });
  const secret = await w.task(ben, { title: "Secret" });
  const listener = { organizationId: w.orgId, ownerMemberId: ana.memberId };
  await db.insert(tables.eventSource).values([
    { ...listener, kind: "slack_channel", name: "#layoffs", slackTeamId: "T1", slackChannelId: "CPRIVATE" },
    { ...listener, kind: "teams_channel", name: "Sales › Deals", teamsChannelId: "19:deals" },
    { ...listener, kind: "teams_channel", name: "HR › Layoffs", teamsChannelId: "19:layoffs", ownerMemberId: ben.memberId },
  ]);

  await say(ana, talk, "Which offer is better?");
  await say(ana, talk, "Pause the spring sale.", { member: true });
  await say(ana, talk, "Paused in Google Ads.\n\nThe campaign “Spring sale”   stays off until you turn it on again.", { expiresAt: new Date(Date.now() + DAY) });
  await say(ana, talk, "Thanks!", { member: true });
  await say(ana, watch, "Stock is fine.");
  await say(ben, talk, "Ben's own conversation.");

  const anas = await w.list(ana), calls = [...asked];
  const byId = (jobs: Job[]) => jobs.map(({ id }) => id).sort();
  assert.deepEqual(byId(anas.mine), [talk, watch, own.id, paused.id, deals.id, layoffs.id].sort());
  assert.deepEqual(byId(anas.team), [shared.id]);
  const find = (id: string) => [...anas.mine, ...anas.team].find((job) => job.id === id)!;
  assert.deepEqual({ ...find(talk), at: "" }, {
    id: talk, title: "Compare offers", service: "gmail", state: "idle", at: "", from: null, task: null, cancels: 0,
    reply: "Paused in Google Ads. The campaign “Spring sale” stays off until you turn it on…", news: null, problem: null,
    conversation: true, pinnedAt: null, archivedAt: null,
  });
  assert.deepEqual([find(watch).title, find(watch).task?.id, find(watch).task?.channel, find(watch).reply], ["Stock watch", linked.id, "slack", null]);
  assert.deepEqual([find(watch).conversation, find(own.id).conversation, find(shared.id).conversation], [true, undefined, undefined], "a task alone has nothing to rename");
  assert.deepEqual([find(own.id).title, find(own.id).task?.canManage, find(own.id).task?.schedule], ["Own", true, { kind: "weekly", time: "09:00", weekdays: [1] }]);
  assert.equal(find(paused.id).state, "paused");
  // What the console lists as conversations, and how many tasks end with each: here its own and the one that only sends there.
  assert.deepEqual(byId([...anas.mine, ...anas.team].filter(({ conversation }) => conversation)), [talk, watch].sort());
  assert.deepEqual([watch, own.id, paused.id, shared.id].map((id) => find(id).cancels), [2, 1, 1, 0]);
  assert.equal((await w.detail(ana, watch)).body.cancels, 2);
  assert.deepEqual([find(shared.id).from, find(shared.id).task?.canManage, find(shared.id).task?.visibility], [{ name: "Ben", image: null }, false, "org"]);
  const times = anas.mine.map(({ at }) => at);
  assert.deepEqual(times, times.toSorted().reverse(), "the latest come first");

  // Ana is not in the private channel, whatever her old listener calls it. In Teams a colleague's listener may know such a name.
  assert.deepEqual([watch, shared.id, paused.id, own.id, deals.id, layoffs.id].map((id) => find(id).task?.room), ["sales", "sales", null, null, "Sales › Deals", null]);
  assert.deepEqual(calls.filter((call) => /^conversations\.(info|list) /.test(call)).sort(), ["conversations.info CPRIVATE", "conversations.info CSALES"], "each channel once, by its ID");
  assert.deepEqual([await w.list(ana), (await w.detail(ana, watch)).body.task?.room], [anas, "sales"]);
  assert.deepEqual(asked, calls, "Slack's answers hold for five minutes");

  // The page of a job tells the same. An expired history is gone, and a card only asks.
  const replies = async () => [(await w.list(ana)).mine.find(({ id }) => id === talk)?.reply, (await w.detail(ana, talk)).body.reply];
  assert.deepEqual(await replies(), [find(talk).reply, find(talk).reply]);
  await db.update(tables.chatStateLists).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(tables.chatStateLists.listKey, "msg-history:" + webThreadId(ana.memberId, talk)));
  assert.deepEqual(await replies(), [null, null]);
  await say(ana, talk, `Turn the sale on again?\n\n1. Yes\n2. No\n${promptAnswers("i1", ["yes", "no"])}`);
  assert.deepEqual(await replies(), [null, null]);

  // An admin manages Ana's team tasks, and sees neither her conversations nor her personal tasks.
  const down = t.mock.method(globalThis, "fetch", async () => { throw new Error("Slack is down."); });
  const bens = await w.list(ben);
  down.mock.restore();
  assert.deepEqual([byId(bens.mine), byId(bens.team)], [[shared.id, secret.id].sort(), [linked.id, paused.id, deals.id, layoffs.id].sort()]);
  assert.ok(bens.team.every(({ task, from }) => task?.canManage && from?.name === "Ana"));
  for (const id of [talk, watch, own.id, extra.id, goal.id, memory.id]) assert.equal((await w.detail(ben, id)).status, 404, id);
  room.name = "";
  for (const jobs of [bens, await w.list(ben)]) assert.equal(jobs.mine.find(({ id }) => id === shared.id)?.task?.room, null, "neither an error nor the channel's ID is a name");

  // A question about a colleague's task stays with that task, and with the member once the team no longer has it.
  await startJob(ana.memberId, shared.id, { title: "Shared", service: null, taskId: shared.id });
  assert.deepEqual([byId((await w.list(ana)).team), (await w.list(ana)).mine.length], [[shared.id], anas.mine.length]);
  const about = (await w.list(ana)).team[0]!;
  assert.deepEqual([about.conversation, about.cancels], [true, 0], "deleting that conversation leaves the colleague's task alone");
  await db.update(tables.reminder).set({ visibility: "personal" }).where(eq(tables.reminder.id, shared.id));
  assert.deepEqual([(await w.list(ana)).team, (await w.list(ana)).mine.length], [[], anas.mine.length + 1]);
});

test("jobs stay private across members, removal and goal identifiers", async (t) => {
  const w = await team(t), owner = await w.join("Owner"), peer = await w.join("Peer"), admin = await w.join("Admin", "admin");
  const job = await w.job(owner, "Private work");
  const goal = await w.task(owner, { capMicros: BigInt(1_000), kind: "once", localStart: new Date(), minuteOfDay: null, weekdays: [], contextMode: "conversation" });
  for (const who of [peer, admin]) {
    assert.deepEqual(await w.detail(who, job), await w.detail(who, newId()));
    assert.equal(await w.remove(who, job), 404);
  }
  for (const who of [owner, peer, admin]) {
    assert.equal((await w.detail(who, goal.id)).status, 404);
    assert.equal(await w.remove(who, goal.id), 404);
    setSessionResolverForTests(async () => who.userId);
    assert.equal((await readGoal(new Request("http://localhost"), { params: Promise.resolve({ orgId: w.orgId, goalId: job }) })).status, 404);
  }
  await db.delete(tables.member).where(eq(tables.member.id, owner.memberId));
  assert.equal((await w.detail(owner, job)).status, 404);
  assert.equal(await w.remove(owner, job), 404);
});

test("a task without a conversation shows how its last run went", async (t) => {
  const w = await team(t), ana = await w.join("Ana");
  const failed = { status: "failed", error: "model_failed" } as const;
  const expected: [Job["state"], number, Run[]][] = [
    ["idle", 5, [{ ago: 60, ...failed }, { ago: 5, text: "Fine." }]],
    ["failed", 4, [{ ago: 60, text: "Fine." }, { ago: 4, ...failed }]],
    ["working", 3, [{ ago: 3, status: "unknown" }]],
    ["failed", 0, []],
  ];
  for (const [state, ago, runs] of expected) {
    const { id } = await w.task(ana, { runs });
    if (!runs.length) await db.insert(tables.reminderOccurrence).values({ reminderId: id, scheduledAt: new Date(), status: "missed" });
    const job = (await w.list(ana)).mine.find((candidate) => candidate.id === id)!;
    assert.deepEqual([job.state, Math.round((Date.now() - Date.parse(job.at)) / 60_000)], [state, ago], JSON.stringify(runs));
  }
  const { id: fresh } = await w.task(ana);
  assert.deepEqual((await w.list(ana)).mine.filter(({ id }) => id === fresh).map(({ state, at }) => [state, Date.now() - Date.parse(at) >= DAY]), [["idle", true]]);
  // With a conversation, what happens there counts too, and an open question comes first.
  const { id: taskId } = await w.task(ana, { to: slack("C1"), visibility: "org", runs: [{ ago: 1, ...failed }] });
  const job = await w.job(ana, "Digest"), threadId = webThreadId(ana.memberId, job);
  await linkJobTask(threadId, taskId);
  const state = async () => (await w.list(ana)).mine.find(({ id }) => id === job)!.state;
  await trackReply(threadId, new Date());
  assert.equal(await state(), "ready");
  await trackJob(threadId, "working");
  assert.equal(await state(), "working");
  await trackJob(threadId, "asks");
  assert.equal(await state(), "asks");
  await trackJob(threadId, "idle");
  await markJobOpened(ana.memberId, job, new Date(Date.now() + 1).toISOString());
  assert.equal(await state(), "idle");
  await db.update(tables.reminder).set({ status: "paused" }).where(eq(tables.reminder.id, taskId));
  assert.equal(await state(), "paused");
});

test("results include other web runs but never private text from another chat app", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin");
  const job = await w.job(ana, "Digest"), threadId = webThreadId(ana.memberId, job);
  const long = "x".repeat(3_000);
  const posted = await w.task(ana, { visibility: "org", runs: [
    ...Array.from({ length: 12 }, (_, i) => ({ ago: 100 - i, text: `Result ${i}` })), { ago: 3 }, { ago: 2, status: "failed" as const, error: "model_failed" }, { ago: 1, text: long, files: ["sales.csv"] }] });
  await linkJobTask(threadId, posted.id);
  const { results } = (await w.detail(ana, job)).body;
  assert.deepEqual(results.map(({ text }) => text), [...Array.from({ length: 9 }, (_, i) => `Result ${i + 3}`), long]);
  assert.deepEqual([results.at(-1)?.files, results.at(-1)?.status], [["sales.csv"], "delivered"]);

  // What the task said in this conversation is in its history.
  const here = await w.task(ana, { to: { platform: "web", channelId: threadId }, runs: [{ ago: 1, text: "Said here" }] });
  await linkJobTask(threadId, here.id);
  await say(ana, job, "Said here", { dateSent: w.minutesAgo(1.01) });
  assert.deepEqual((await w.detail(ana, job)).body.results, []);
  assert.deepEqual((await w.detail(ana, here.id)).status, 200, "its own ID still finds it");

  // A team task that writes to its creator's private chat.
  const direct = await w.task(ana, { visibility: "org", to: { platform: "telegram", channelId: "telegram:1" }, runs: [{ ago: 1, text: "Ana's salary", files: ["salary.pdf"] }] });
  assert.deepEqual((await w.detail(ana, direct.id)).body.results, []);
  const seen = await w.detail(ben, direct.id);
  assert.deepEqual([seen.status, seen.body.results], [200, []]);
  assert.doesNotMatch(JSON.stringify([seen, await w.list(ben)]), /salary/);
  for (const who of [ana, ben]) assert.deepEqual((await w.console(who, direct.id)).runs.map(({ messages }) => messages), [[]], "the console leaves it out for everyone");
  assert.deepEqual([(await w.console(ana, here.id)).runs[0]?.job, (await w.console(ana, posted.id)).runs[0]?.job], [job, undefined]);
});

test("reports that the job's own conversation no longer has can still be read, each of them once", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin");
  const job = await w.job(ana, "Morning update"), threadId = webThreadId(ana.memberId, job);
  const texts = async () => (await w.detail(ana, job)).body.results.map(({ text }) => text);
  // Turned off, so nothing keeps the conversation from expiring.
  const task = await w.task(ana, { status: "paused", to: { platform: "web", channelId: threadId },
    runs: [{ ago: 30, text: "Monday" }, { ago: 20, text: "Tuesday" }, { ago: 10, text: "Wednesday" }] });
  await linkJobTask(threadId, task.id);
  for (const [ago, text] of [[30.01, "Monday"], [20.01, "Tuesday"], [10.01, "Wednesday"]] as const) await say(ana, job, text, { dateSent: w.minutesAgo(ago), expiresAt: new Date(Date.now() + DAY) });
  assert.deepEqual(await texts(), [], "the conversation has them all");

  const history = eq(tables.chatStateLists.listKey, "msg-history:" + threadId);
  await db.update(tables.chatStateLists).set({ expiresAt: new Date(Date.now() - 1_000) }).where(history);
  assert.deepEqual(await texts(), ["Monday", "Tuesday", "Wednesday"], "it expired");
  await say(ana, job, "Why did it drop?", { member: true });
  assert.deepEqual(await texts(), ["Monday", "Tuesday", "Wednesday"], "a new message does not hide them");

  await db.delete(tables.chatStateLists).where(history);
  await say(ana, job, "Wednesday", { dateSent: w.minutesAgo(10.01) });
  assert.deepEqual(await texts(), ["Monday", "Tuesday"], "only the oldest messages were dropped");
  assert.equal((await w.detail(ben, job)).status, 404);
});

test("a job says what waits in its conversation, in the words of a notification", async (t) => {
  await loadWebChannel();
  const { appendReply } = await import("../../agent/channels/web");
  const w = await team(t), ana = await w.join("Ana"), job = await w.job(ana, "Stock check"), threadId = webThreadId(ana.memberId, job);
  const now = async () => {
    const [listed] = (await w.list(ana)).mine, { state, news } = (await w.detail(ana, job)).body;
    assert.deepEqual([listed?.state, listed?.news], [state, news]);
    return [state, news];
  };
  await appendReply(threadId, "report", "Yesterday you sold\n\n# $9,480\n\n12% more than last Wednesday");
  assert.deepEqual(await now(), ["ready", { title: "Yesterday you sold $9,480", body: "12% more than last Wednesday" }]);
  await markJobOpened(ana.memberId, job, new Date().toISOString());
  assert.deepEqual(await now(), ["idle", null]);

  await appendReply(threadId, "card", `The grey throw runs out in 3 days.\n\nSend an email?  \nTo: mia@example.test\n\n1. Approve\n2. Deny\n\n${promptAnswers("card", ["approve", "deny"])}`);
  await trackJob(threadId, "asks");
  assert.deepEqual(await now(), ["asks", { title: "The grey throw runs out in 3 days", body: "Send an email?\nTo: mia@example.test" }]);
  await trackJob(threadId, "working");
  assert.deepEqual(await now(), ["working", null]);
  // Waka says why only after the failure is noted.
  await trackJob(threadId, "failed");
  assert.deepEqual(await now(), ["failed", null]);
  await appendReply(threadId, "notice", "“Stock check” couldn’t run because your team is out of credits. Ask Ben to add more.");
  assert.deepEqual(await now(), ["failed", { title: "Stock check", body: "“Stock check” couldn’t run because your team is out of credits.\nAsk Ben to add more." }]);
});

test("the last run says why it failed or that it asks its creator, and only who manages the task can send a kept result again", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin"), lea = await w.join("Lea");
  const refused: Run = { ago: 2, status: "failed", error: "slack_send_failed http=404", kept: "Salaries are up." };
  const found = async (who: Person, id: string) => {
    const { state, problem, results } = (await w.detail(who, id)).body, listed = await w.list(who);
    assert.doesNotMatch(JSON.stringify([results, listed]), /Salaries/, "what Slack refused stays private");
    const last = results.at(-1)?.problem?.code ?? null;
    assert.deepEqual([problem, [...listed.mine, ...listed.team].find((job) => job.id === id)?.problem], [last, last], "the list says why, too");
    return [state, results.map(({ status, text, problem }) => [status, text, problem])];
  };
  const shared = await w.task(ana, { visibility: "org", to: slack("C1"), runs: [{ ago: 60, text: "Fine." }, refused] });
  for (const [who, canResend] of [[ana, true], [ben, true], [lea, false]] as const) {
    assert.deepEqual(await found(who, shared.id), ["failed", [["failed", "", { code: "slack_send_failed", canResend }]]]);
  }
  const back = await w.task(ana, { visibility: "org", to: slack("C1"), runs: [{ ...refused, ago: 5 }, { ago: 1, text: "Fine again." }] });
  assert.deepEqual(await found(ana, back.id), ["idle", []]);
  const offline = await w.task(ana, { visibility: "org", to: slack("C1") });
  await db.insert(tables.reminderOccurrence).values({ reminderId: offline.id, scheduledAt: new Date(), status: "missed" });
  assert.deepEqual(await found(ana, offline.id), ["failed", [["missed", "", { code: "missed", canResend: false }]]]);

  // The history of the job's own conversation tells what went wrong there.
  const job = await w.job(ana, "Digest"), threadId = webThreadId(ana.memberId, job);
  const here = await w.task(ana, { to: { platform: "web", channelId: threadId }, runs: [{ ago: 1, status: "failed", error: "model_failed" }] });
  await linkJobTask(threadId, here.id);
  assert.deepEqual((await found(ana, job))[1], []);

  const long = await w.task(ana, { visibility: "org", to: slack("C1"), runs: [{ ago: 1, status: "unknown" }] });
  const run = await db.query.reminderOccurrence.findFirst({ where: { reminderId: long.id } });
  await db.insert(tables.chatStateCache).values({ keyPrefix: "scheduled-budget", cacheKey: run!.id, value: JSON.stringify({ auth: { attributes: { scheduledOccurrenceId: run!.id } } }) });
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, run!.id)));
  assert.deepEqual(await found(ana, long.id), ["asks", [["awaiting_continuation", "", undefined]]]);
  assert.deepEqual(await found(ben, long.id), ["working", []], "Ben cannot answer for Ana");
  assert.deepEqual((await w.list(ben)).team.find(({ id }) => id === long.id)?.state, "working");
});

test("a task created for a job delivers there and runs it", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin");
  await db.insert(tables.whatsappBinding).values({ memberId: ana.memberId, waUserId: `wa-${ana.userId}`, boundAt: new Date() });
  const job = await w.job(ana, "Digest"), bens = await w.job(ben, "Ben's");
  for (const target of [bens, newId(), job.toUpperCase(), "chat", `x:${job}`, "", null, 7, [job]]) {
    for (const platform of ["web", undefined]) {
      const refused = await w.create(ana, { platform, job: target });
      assert.deepEqual([refused.status, refused.body.error], [400, "target_invalid"], JSON.stringify(target));
    }
  }
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, w.orgId)), 0);

  const here = (await w.create(ana, { platform: "web", job })).body.reminder!.id;
  assert.equal((await taskOf(here))?.chat?.channelId, webThreadId(ana.memberId, job));
  assert.equal((await readJob(ana.memberId, job))?.taskId, here);
  const elsewhere = (await w.create(ana, { job })).body.reminder!.id;
  assert.equal((await taskOf(elsewhere))?.chat ?? null, null, "WhatsApp gets the results");
  assert.equal((await readJob(ana.memberId, job))?.taskId, elsewhere);
  const own = (await w.create(ana, { platform: "web" })).body.reminder!.id;
  assert.equal((await taskOf(own))?.chat?.channelId, webThreadId(ana.memberId));
  assert.deepEqual((await w.list(ana)).mine.map(({ id }) => id).sort(), [job, own].sort());
  assert.equal((await readJob(ben.memberId, bens))?.taskId, null);
});

test("deleting a job takes its conversation, its task and what that remembers, and nothing else", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "waka-jobs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: dir, S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "" });
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin"), lea = await w.join("Lea");
  const [job, kept] = [newId(), newId()];
  for (const id of [undefined, job, kept]) await seedWebConversation(w.orgId, ana.memberId, id);
  await seedWebConversation(w.orgId, ben.memberId, job);
  const others = async () => [await webConversation(ana.memberId), await webConversation(ana.memberId, kept), await webConversation(ben.memberId, job)];
  const before = await others();
  const here = await w.task(ana, { to: { platform: "web", channelId: webThreadId(ana.memberId, job) }, runs: [{ ago: 1, text: "Private" }] });
  const linked = await w.task(ana, { visibility: "org", to: slack("C1") });
  await linkJobTask(webThreadId(ana.memberId, job), linked.id);
  const own = await w.task(ana);
  const objects = workspaceBlobStore().objects();
  const memory = [here, own].map((task) => eveMemoryObjectKey("task", [w.orgId, task.id, "personal", "web", "direct", task.chatId!]));
  for (const key of memory) await objects.put(key, Buffer.from("Ana likes short reports."));

  assert.deepEqual([await w.remove(lea, job), await w.remove(ana, newId()), await w.remove(ana, "chat")], [404, 404, 404]);
  assert.equal(await w.remove(lea, linked.id), 403, "a colleague's task is not hers to cancel");
  const deleteMany = t.mock.method(LocalDirObjectStore.prototype, "deleteMany", async () => { throw new Error("Storage unavailable"); });
  assert.equal(await w.remove(ana, job), 200);
  assert.equal(deleteMany.mock.callCount(), 1);
  deleteMany.mock.restore();
  assert.deepEqual(await webConversation(ana.memberId, job), []);
  assert.deepEqual(await others(), before);
  assert.deepEqual([(await taskOf(here.id))?.status, (await taskOf(linked.id))?.status, (await taskOf(own.id))?.status], ["cancelled", "cancelled", "active"]);
  assert.equal(await w.remove(ana, job), 404);
  assert.ok(await objects.head(memory[0]!));
  const queued = await db.query.chatStateCache.findMany({ where: { keyPrefix: "openwaka:private-storage-cleanup" } });
  const pending = queued.find(({ value }) => value.includes(JSON.stringify(memory[0])));
  assert.ok(pending);
  await retryPrivateStorageCleanup(() => workspaceBlobStore().objects(), { ids: [pending.cacheKey], now: pending.updatedAt });
  assert.deepEqual([await objects.head(memory[0]!), Boolean(await objects.head(memory[1]!))], [null, true]);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix: pending.keyPrefix, cacheKey: pending.cacheKey } }), undefined);

  // Deleting a question about a colleague's task leaves the task to them, also for an admin. Without a question, an admin cancels it.
  const shared = await w.task(ana, { visibility: "org", contextMode: "task" });
  for (const who of [lea, ben]) {
    await startJob(who.memberId, shared.id, { title: "Task", service: null, taskId: shared.id });
    assert.equal(await w.remove(who, shared.id), 200);
    assert.deepEqual([await readJob(who.memberId, shared.id), (await taskOf(shared.id))?.status], [null, "active"]);
  }
  assert.equal(await w.remove(ben, shared.id), 200);
  assert.equal((await taskOf(shared.id))?.status, "cancelled");
});

test("a member renames, pins and archives their own conversation, and nobody else can", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin");
  const job = await w.job(ana, "Compare offers", "gmail"), before = await w.list(ana);
  for (const input of [{}, { title: "" }, { title: " \n\u0000 " }, { title: 7 }, { title: null }, { pinned: "yes" }, { archived: null }, { pinned: true, state: "idle" }, [], null, "", "{"]) {
    const refused = await w.change(ana, job, input);
    assert.deepEqual([refused.status, refused.body.error], [400, "invalid_input"], JSON.stringify(input));
  }
  const alone = await w.task(ana), goal = await w.task(ana, { capMicros: BigInt(1_000), kind: "once", localStart: new Date(), minuteOfDay: null, weekdays: [], contextMode: "conversation" });
  const missing = await w.change(ana, newId(), { pinned: true });
  assert.deepEqual([missing.status, missing.body], [404, { error: "not_found" }]);
  // Neither the admin's right to manage a task nor the member's own task makes a conversation.
  for (const [who, id] of [[ben, job], [ana, alone.id], [ana, goal.id], [ana, "chat"], [ana, "a\u0000"], [ana, job.toUpperCase()]] as const) {
    assert.deepEqual(await w.change(who, id, { title: "Mine", archived: true }), missing, id);
  }
  assert.deepEqual((await w.list(ana)).mine.filter(({ id }) => id !== alone.id), before.mine, "nothing changed");

  const { status, body: named } = await w.change(ana, job, { title: "  Office \n\t chairs\u0000 " });
  assert.deepEqual([status, named], [200, { ...before.mine[0], title: "Office chairs" }], "it is as recent as before");
  assert.deepEqual([(await w.list(ana)).mine[0], (await w.detail(ana, job)).body], [named, { ...named, results: [] }]);
  const long = (await w.change(ana, job, { title: "🪑".repeat(81) })).body.title;
  assert.deepEqual([Array.from(long).length, long.endsWith("🪑…")], [80, true]);
  assert.equal((await w.change(ana, job, { title: "\ud800 half" })).body.title, "\ufffd half");

  const pinned = (await w.change(ana, job, { pinned: true, title: "Chairs" })).body;
  assert.deepEqual([pinned.title, Math.abs(Date.now() - Date.parse(pinned.pinnedAt!)) < 60_000, pinned.archivedAt], ["Chairs", true, null]);
  const archived = (await w.change(ana, job, { archived: true })).body;
  assert.deepEqual([archived.pinnedAt, archived.archivedAt === null], [pinned.pinnedAt, false], "each field on its own");
  assert.deepEqual((await w.change(ana, job, { pinned: false, archived: false })).body, { ...pinned, pinnedAt: null });
  await db.delete(tables.member).where(eq(tables.member.id, ana.memberId));
  assert.equal((await w.change(ana, job, { pinned: true })).status, 404);
});

test("each thing a member changes about a conversation is counted once, without its title", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben"), job = await w.job(ana, "Offers"), events = captureProductEvents(t);
  await w.change(ana, job, { title: "Chairs", pinned: true, archived: true });
  await w.change(ana, job, { pinned: false, archived: false });
  const sent: Awaited<ReturnType<typeof events.next>>[] = [];
  while (sent.length < 5) sent.push(await events.next());
  assert.deepEqual(sent.map((event) => [event.event, event.distinct_id, ownProperties(event)]), ["rename", "pin", "archive", "unpin", "restore"]
    .map((change) => ["waka_job_changed", ana.userId, { source: "web", product: "waka", org_id: w.orgId, change }]));
  // Refused requests, someone else's conversation, and one that comes back by itself.
  await w.change(ana, job, { title: " " });
  await w.change(ben, job, { pinned: true });
  await w.change(ana, newId(), { archived: true });
  await trackReply(webThreadId(ana.memberId, job), new Date());
  await events.none();
});

test("the member's title stays, whatever happens in the conversation or to its task", async (t) => {
  await loadWebChannel();
  const { appendReply } = await import("../../agent/channels/web");
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben");
  const job = await w.job(ana, "Compare offers"), threadId = webThreadId(ana.memberId, job);
  const shared = await w.task(ben, { title: "Stock", visibility: "org", to: slack("C1") });
  await startJob(ana.memberId, shared.id, { title: "Stock", service: null, taskId: shared.id });
  const titles = async (id: string) => {
    const { mine, team } = await w.list(ana);
    return [[...mine, ...team].find((found) => found.id === id)?.title, (await w.detail(ana, id)).body.title, (await readJob(ana.memberId, id))?.title];
  };
  const rename = (title: string) => db.update(tables.reminder).set({ title }).where(eq(tables.reminder.id, shared.id));
  await rename("Stock check");
  assert.deepEqual((await titles(shared.id)).slice(0, 2), ["Stock check", "Stock check"], "until then it goes by the task's title");

  await w.change(ana, job, { title: "Chairs" });
  await w.change(ana, shared.id, { title: "Warehouse" });
  await rename("Stock report");
  for (const id of [job, shared.id]) {
    const thread = webThreadId(ana.memberId, id);
    await startJob(ana.memberId, id, { title: "Again", service: null, taskId: null }, "quiet");
    for (const state of ["working", "asks", "failed", "idle"] as const) await trackJob(thread, state);
    await trackReply(thread, new Date());
    await markJobOpened(ana.memberId, id, new Date().toISOString());
  }
  await linkJobTask(threadId, (await w.task(ana, { title: "Weekly offers", to: slack("C2") })).id);
  assert.deepEqual([await titles(job), await titles(shared.id)], [Array(3).fill("Chairs"), Array(3).fill("Warehouse")]);
  assert.deepEqual([(await w.list(ben)).mine.map(({ title }) => title), (await taskOf(shared.id))?.title], [["Stock report"], "Stock report"], "for Ana only");

  // A notification whose point is too long for a title goes under the job's.
  await appendReply(threadId, "report", "The offers of the three suppliers differ by less than two percent this week.");
  assert.equal((await w.detail(ana, job)).body.news?.title, "Chairs");
});

test("changes of the member and of Setall at the same time do not lose each other", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), job = await w.job(ana, "Offers"), threadId = webThreadId(ana.memberId, job);
  const task = await w.task(ana, { to: slack("C1") }), read = new Date(Date.now() + 1_000), replied = new Date();
  for (let round = 0; round < 5; round++) {
    await Promise.all([
      w.change(ana, job, { title: `Chairs ${round}` }), w.change(ana, job, { pinned: true }), w.change(ana, job, { archived: true }),
      trackReply(threadId, replied), trackJob(threadId, "working"), linkJobTask(threadId, task.id), markJobOpened(ana.memberId, job, read.toISOString()),
      startJob(ana.memberId, job, { title: "Again", service: null, taskId: null }, `quiet-${round}`),
    ]);
    const record = (await readJob(ana.memberId, job))!;
    assert.deepEqual(
      [record.title, Boolean(record.pinnedAt), Boolean(record.archivedAt), record.repliedAt, record.state, record.taskId, record.openedAt, record.quiet?.length],
      [`Chairs ${round}`, true, true, replied.toISOString(), "working", task.id, read.toISOString(), round + 1]);
    await db.update(tables.chatStateCache).set({ value: JSON.stringify({ title: "Offers", service: null, taskId: null, state: "idle", at: record.at, quiet: record.quiet }) })
      .where(eq(tables.chatStateCache.cacheKey, job));
  }
});

test("an archived conversation leaves the list until Setall writes there, and never hides a question", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben");
  const job = await w.job(ana, "Offers"), threadId = webThreadId(ana.memberId, job), other = await w.job(ana, "Other");
  const places = async (id: string) => {
    const [open, archived] = [await w.list(ana), await w.list(ana, "?archived=1")];
    assert.deepEqual(archived.team, []);
    const { archivedAt } = (await w.detail(ana, id)).body, has = (jobs: Job[]) => jobs.some((found) => found.id === id);
    assert.equal(archivedAt !== null, has(archived.mine), "the job says where it is");
    return [has(open.mine) && "mine", has(open.team) && "team", has(archived.mine) && "archived"].filter(Boolean);
  };
  const writes = async (id = job) => { await trackReply(webThreadId(ana.memberId, id), new Date(Date.now() + 1)); await new Promise((done) => setTimeout(done, 5)); };
  await writes();
  assert.notEqual((await w.change(ana, job, { archived: true })).body.archivedAt, null, "also with an unread reply");
  assert.deepEqual([await places(job), await places(other)], [["archived"], ["mine"]]);
  // A scheduled run that has nothing to say, a failure without words, and reading.
  for (const state of ["working", "idle", "failed", "idle"] as const) await trackJob(threadId, state, { run: "run" });
  await markJobOpened(ana.memberId, job, new Date().toISOString());
  assert.deepEqual(await places(job), ["archived"]);
  await writes();
  assert.deepEqual(await places(job), ["mine"]);

  // It can be archived again, and also while a question waits, which keeps it in the list.
  await w.change(ana, job, { archived: true });
  assert.deepEqual(await places(job), ["archived"]);
  await trackJob(threadId, "asks");
  assert.deepEqual(await places(job), ["mine"]);
  assert.equal((await w.change(ana, job, { archived: true })).body.archivedAt, null);
  await trackJob(threadId, "working");
  assert.deepEqual(await places(job), ["archived"], "answered");

  // What a task sends elsewhere is not in the conversation. A run that asks there still waits for the member.
  const task = await w.task(ana, { to: slack("C1"), runs: [{ ago: 1, status: "unknown" }] });
  await linkJobTask(webThreadId(ana.memberId, other), task.id);
  await w.change(ana, other, { archived: true });
  assert.deepEqual(await places(other), ["archived"]);
  const run = await db.query.reminderOccurrence.findFirst({ where: { reminderId: task.id } });
  const asking = { keyPrefix: "scheduled-budget", cacheKey: run!.id, value: JSON.stringify({ auth: { attributes: { scheduledOccurrenceId: run!.id } } }) };
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, run!.id)));
  await db.insert(tables.chatStateCache).values(asking);
  assert.deepEqual(await places(other), ["mine"]);

  // The conversation about a teammate's task takes that task out of the team's jobs, for this member only.
  const shared = await w.task(ben, { visibility: "org", to: slack("C1") });
  await startJob(ana.memberId, shared.id, { title: "Task", service: null, taskId: shared.id });
  assert.deepEqual(await places(shared.id), ["team"]);
  await w.change(ana, shared.id, { archived: true });
  assert.deepEqual([await places(shared.id), (await w.list(ben)).mine.map(({ id }) => id)], [["archived"], [shared.id]]);
  await w.change(ana, shared.id, { archived: false });
  assert.deepEqual(await places(shared.id), ["team"]);
});

test("only the turn that archived a conversation may write there and leave it archived", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), job = await w.job(ana, "Offers"), threadId = webThreadId(ana.memberId, job);
  const actor = { organizationId: w.orgId, userId: ana.userId, role: "member" }, turn = { sessionId: "one", turnId: "turn_3" };
  const archive = async (said?: typeof turn) => { const changed = await changeJob(actor, job, { archived: true }, said); assert.ok(changed.ok && changed.job.archivedAt); };
  const writes = async (said?: typeof turn) => {
    await new Promise((done) => setTimeout(done, 5));
    await trackReply(threadId, new Date(), said);
    return (await w.list(ana, "?archived=1")).mine.length === 1;
  };
  await archive(turn);
  assert.deepEqual([await writes(turn), await writes(turn)], [true, true], "each part of the answer");
  assert.deepEqual([await writes(), await writes(turn)], [false, false], "it does not go back after something else was written");
  // Eve counts the turns of each session from the start.
  for (const other of [{ sessionId: "two", turnId: "turn_3" }, { sessionId: "one", turnId: "turn_4" }]) {
    await archive(turn);
    assert.equal(await writes(other), false, JSON.stringify(other));
  }
  // The page archives it while an answer is on its way.
  await archive(turn);
  await archive();
  assert.equal(await writes(turn), false);
});

test("search finds a member's own conversations by title and by what their pages show", async (t) => {
  const w = await team(t), elsewhere = await team(t), ana = await w.join("Ana"), ben = await w.join("Ben", "admin");
  // Ana's membership in another team is another member.
  const away: Person = { organizationId: elsewhere.orgId, userId: ana.userId, memberId: `m-${elsewhere.orgId}-${ana.userId}` };
  await makeTestMember(elsewhere.orgId, ana.userId);
  const ids = async (text: string, who = ana) => (await w.search(who, text)).body.items.map(({ id }) => id);
  const at = (minutes: number) => ({ dateSent: w.minutesAgo(minutes) });
  const offers = await w.job(ana, "Office CHAIRS"), sale = await w.job(ana, "Spring"), bens = await w.job(ben, "Ben's chairs"), theirs = await elsewhere.job(away, "Chairs there");
  await say(ana, sale, "I need new chairs.", { member: true, ...at(9) });
  await say(ana, sale, `${"Before that. ".repeat(20)}The grey\n\n**Chairs** cost 20% less, "today" only. ${"After that. ".repeat(20)}`, at(8));
  await say(ana, sale, "Anything else?", at(7));
  await say(ana, undefined, "You asked about chairs in March.", at(6));
  for (const [who, id] of [[ben, bens], [ben, undefined], [away, theirs], [away, undefined]] as const) await say(who, id, "Secret chairs.");

  const { status, body: { items } } = await w.search(ana, "  chairs ");
  assert.equal(status, 200);
  assert.deepEqual(items.map(({ id, title }) => [id, title]), [[offers, "Office CHAIRS"], ["chat", "Setall"], [sale, "Spring"]], "the latest first");
  assert.deepEqual([items[0]!.excerpt, items[1]!.excerpt, items[1]!.at, items[2]!.at], [null, "You asked about chairs in March.", w.minutesAgo(6).toISOString(), w.minutesAgo(8).toISOString()]);
  assert.match(items[2]!.excerpt!, /^….*Before that\. The grey \*\*Chairs\*\* cost 20% less, "today" only\. After.*…$/);
  assert.ok(items[2]!.excerpt!.length < 170);
  assert.deepEqual([await ids("chairs", ben), (await elsewhere.search(away, "chairs")).body.items.map(({ id }) => id)], [["chat", bens], ["chat", theirs]]);

  // Wildcards, quotes and backslashes are ordinary characters, and the names of stored fields are no words.
  await say(ana, offers, "Saved in C:\\new_files", at(5));
  for (const [text, found] of [["20%", [sale]], ["2%0", []], ["%", [sale]], ["_", [offers]], ["new_files", [offers]], ["newXfiles", []], ["c:\\NEW", [offers]], ["\\", [offers]],
    ["\"today\"", [sale]], ["dateSent", []], ["isMe", []], ["", []], [" \u0000", []]] as const) assert.deepEqual(await ids(text), found, JSON.stringify(text));
  assert.deepEqual([(await w.search(ana, "x".repeat(200))).status, (await w.search(ana, "x".repeat(201))).status], [200, 400]);

  // The renamed title counts, and archived conversations are found too.
  await w.change(ana, offers, { title: "ÜBERBLICK", archived: true });
  assert.deepEqual([await ids("überblick"), await ids("office")], [[offers], []]);

  await db.update(tables.chatStateLists).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(tables.chatStateLists.listKey, "msg-history:" + webThreadId(ana.memberId, sale)));
  assert.deepEqual(await ids("20%"), [], "an expired history is gone");
  await w.remove(ana, offers);
  assert.deepEqual(await ids("überblick"), []);
});

test("search takes the words in the body, only from a member, and still answers clients that put them in the address", async (t) => {
  const w = await team(t), elsewhere = await team(t), ana = await w.join("Ana"), eve = await elsewhere.join("Eve", "owner");
  const job = await w.job(ana, "Office chairs");
  await elsewhere.job(eve, "Chairs there");
  const found = await w.ask(ana, { q: "chairs" });
  assert.deepEqual([found.status, found.body.items.map(({ id }) => id)], [200, [job]]);
  assert.deepEqual(await w.ask(ana, { q: " " }), { status: 200, body: { items: [] } });
  const invalid = { status: 400, body: { error: "invalid_input" } };
  for (const input of [{ q: "x".repeat(201) }, {}, { q: 7 }, { q: null }, ["chairs"], null, "chairs", "{", ""]) assert.deepEqual(await w.ask(ana, input), invalid, JSON.stringify(input));
  // Someone from another team learns nothing about this one, also not from a request that is invalid.
  for (const input of [{ q: "chairs" }, "{"]) assert.deepEqual(await w.ask(eve, input), { status: 404, body: { error: "not_found" } });
  assert.deepEqual(await w.ask({ userId: "" }, { q: "chairs" }), { status: 401, body: { error: "unauthorized" } });

  assert.deepEqual(await w.searchByAddress(ana, "chairs"), found);
  assert.deepEqual([await w.searchByAddress(ana, ""), await w.searchByAddress(ana, "x".repeat(201))], [{ status: 200, body: { items: [] } }, invalid]);
});

test("a search that the database fails keeps the words out of its error, which the server logs", async (t) => {
  t.mock.method(db.$client, "query", async () => { throw new Error("Connection terminated"); });
  await assert.rejects(searchMessages("member", [], "zeppelin"), (error) => {
    assert.match(inspect(error), /Connection terminated/);
    assert.doesNotMatch(inspect(error, { depth: null, showHidden: true }), /zeppelin/);
    return true;
  });
});

test("search leaves out what the page wrote itself and the markup of cards", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), job = newId();
  await startJob(ana.memberId, job, { title: "Digest", service: null, taskId: null }, "starter");
  const threadId = webThreadId(ana.memberId, job);
  await say(ana, job, "Report revenue in a fixed shape.", { id: "starter", member: true });
  const found = async (text: string) => (await w.search(ana, text)).body.items.map(({ id, excerpt }) => [id === job ? "job" : id, excerpt]);
  assert.deepEqual(await found("fixed shape"), []);
  await say(ana, job, "Yesterday: revenue is up.");
  assert.deepEqual(await found("REVENUE"), [["job", "Yesterday: revenue is up."]]);

  const card = `<!--waka-batch:session.ask-->\nSend 2 emails?\n- mia@example.test<br>Hello \\<Mia\\>\n- owen@example.test\n\n1. Approve\n2. Deny\n${promptAnswers("ask", ["approve", "deny"])}`;
  await say(ana, job, card);
  await say(ana, job, clickMessage("ask", "Approve the emails"), { member: true });
  await say(ana, undefined, WEB_CHAT_INTRO, { member: true });
  for (const text of ["waka", "session.ask", "<br>", "answers", "intro", "the emails"]) assert.deepEqual(await found(text), [], text);
  assert.deepEqual(await found("send 2"), [["job", "Send 2 emails? - mia@example.test Hello <Mia> - owen@example.test 1. Approve 2. Deny"]]);
  await say(ana, job, "Setall sent both.", { member: true });
  await say(ana, job, `Go on?\n\n1. Yes\n2. No\n${promptAnswers("setall", ["yes", "no"])}`);
  assert.deepEqual(await found("setall"), [["job", "Setall sent both."]], "a newer card does not hide the words before it");

  await say(ana, job, "May I use more credits?", { id: "run-1" });
  assert.equal((await found("more credits")).length, 1);
  await db.insert(tables.chatStateCache).values({ keyPrefix: "web", cacheKey: `answered:run-1:${threadId}`, value: '"expired"' });
  assert.deepEqual(await found("more credits"), [], "the page drops a card that expired");
});

test("search stops at the 30 most recent conversations", async (t) => {
  const w = await team(t), ana = await w.join("Ana"), jobs: string[] = [];
  for (let i = 0; i < 32; i++) {
    const id = await w.job(ana, i % 2 ? "Chairs" : "Tables");
    if (i % 2 === 0) await say(ana, id, "Chairs too.", { dateSent: w.minutesAgo(100 - i) });
    await db.update(tables.chatStateCache).set({ value: JSON.stringify({ ...await readJob(ana.memberId, id), at: w.minutesAgo(100 - i).toISOString() }) }).where(eq(tables.chatStateCache.cacheKey, id));
    jobs.unshift(id);
  }
  assert.deepEqual((await w.search(ana, "chairs")).body.items.map(({ id }) => id), jobs.slice(0, 30));
});
