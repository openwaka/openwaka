import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import type { DynamicContext, ToolContext } from "eve/tools";
import { db, ensureChat, setConnectionToolPolicy, tables, webThreadId, type ToolPolicyMode } from "@waka/db";
import { makeTestMember, makeTestUser } from "@waka/db/testing";

import { cancelTrackedReminder, editTrackedReminder } from "../../lib/reminder-analytics";
import { connectorTools } from "../tools/connectors";
import { reminderTools } from "../tools/reminders";
import { approvalCard } from "./approval-fixture";
import { hasConsentSection } from "./scheduled-consent-copy";
import { approvedActionsNote } from "./scheduled-consent-run";
import { taskConsents, type TaskConsent } from "./scheduled-consent-store";
import { dispatchDueReminders } from "./scheduled-run";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

const send = "gmail.send_email", list = "gmail.list_messages", add = "gmail.create_email_draft", trash = "gmail.trash_message", draft = "gmail.send_draft";
const object = (names: string[]) => ({ type: "object", properties: Object.fromEntries(names.map(name => [name, {}])), additionalProperties: false });
const catalog = [
  { actionId: send, service: "gmail", operationType: "write", displayName: "Send email", inputSchema: object(["to", "cc", "subject", "body"]) },
  { actionId: draft, service: "gmail", operationType: "write", displayName: "Send draft", inputSchema: object(["id"]) },
  { actionId: list, service: "gmail", operationType: "read", inputSchema: object(["query"]) },
  { actionId: add, service: "gmail", operationType: "write", displayName: "Create email draft", inputSchema: object(["to", "body"]) },
  { actionId: trash, service: "gmail", operationType: "destructive", inputSchema: object(["id"]) },
];
const report = { actionId: send, fixed: { to: "boss@example.test", subject: "Weekly report" }, variable: ["body"] };
const call = { actionId: send, input: { to: "boss@example.test", subject: "Weekly report", body: "All good" } };
const heading = /After you approve, this task will do the following without asking again:/;
after(() => db.$client.end());

async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  const { orgId, userId, memberId } = f;
  Object.assign(process.env, { OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture", OOMOL_PROJECT_ID: "fixture",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test" });
  // Stands in for the table.
  const stored = new Map<string, TaskConsent[]>();
  t.mock.method(taskConsents, "read", async (id: string) => structuredClone(stored.get(id) ?? []));
  t.mock.method(taskConsents, "list", async (ids: string[]) => new Map(ids.flatMap(id => stored.has(id) ? [[id, structuredClone(stored.get(id)!)] as const] : [])));
  t.mock.method(taskConsents, "replace", async (id: string, consents: TaskConsent[]) => { stored.set(id, structuredClone(consents)); });
  t.mock.method(taskConsents, "clear", async (id: string) => { stored.delete(id); });
  const sent: unknown[] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (!String(url).includes("connector.example.test") && !String(url).endsWith("/mcp")) return fetch(url, options);
    if (String(url).endsWith("/mcp")) {
      const rpc = JSON.parse(String(options.body)), id = rpc.params.arguments.actionId;
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: id ? { action: catalog.find(item => item.actionId === id) } : { actions: catalog } } });
    }
    sent.push(JSON.parse(String(options.body)));
    return Response.json({ data: { output: { ok: true } } });
  });
  async function account(label: string, scope: "personal" | "team", owner = memberId) {
    const id = randomUUID();
    await db.insert(tables.connection).values({
      id, organizationId: orgId, provider: "gmail", accountLabel: label, status: "active", connectedAccountId: "grant-" + id,
      remoteProjectId: "fixture", providerConfigId: "config", remoteUserId: scope === "personal" ? owner : orgId, ownerMemberId: scope === "personal" ? owner : null,
    });
    return id;
  }
  const threadId = webThreadId(memberId);
  await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" });
  const turn = { id: randomUUID() };
  const current = memberAuth("waka-web", f, { webThreadId: threadId });
  const chat = { session: { id: randomUUID(), auth: { current, initiator: current }, turn }, turn, now: new Date(), channel: { metadata: { threadId } },
    abortSignal: AbortSignal.timeout(60_000), getToken: async () => ({}), memo: async (_key: unknown, run: () => unknown) => run() };
  const tools = async (ctx: unknown = chat) => (await reminderTools(ctx as DynamicContext))!;
  const weekly = { kind: "weekly", time: "09:00", weekdays: [1], title: "Report", instruction: "Send the weekly report to my boss." };
  const create = async (actions: unknown[] | undefined, more: Record<string, unknown> = {}, ctx: unknown = chat) =>
    approvalCard((await tools(ctx)).schedule_task, { ...weekly, ...(actions && { actions }), ...more }, ctx);
  const update = async (input: Record<string, unknown>) => approvalCard((await tools()).update_scheduled_task, input, chat);
  const saved = async (actions: unknown[], more: Record<string, unknown> = {}) => {
    const card = await create(actions, more);
    const text = await card.approve();
    const { task } = await card.execute() as { task: { id: string } };
    return { id: task.id, text };
  };
  const policy = (connectionId: string, actionId: string, mode: ToolPolicyMode | null) => setConnectionToolPolicy({ connectionId, actionId, mode, updatedByUserId: userId });
  /** A real scheduled run of a task that holds these consents. */
  async function run(consents: Partial<TaskConsent>[], connectionId: string, visibility: "personal" | "org" = "personal", target = "web") {
    const { ctx, task } = await scheduledToolsContext(f, target, visibility);
    stored.set(task.id, consents.map(consent => ({ connectionId, connectedAccountId: "grant-" + connectionId, actionId: send, approvedByUserId: userId,
      fixed: report.fixed, variable: report.variable, ...consent })));
    return { ctx: { ...ctx, getToken: async () => ({}) } as unknown as ToolContext, task };
  }
  const connectors = connectorTools(process.env)!;
  const action = connectors.connector_execute_action;
  /** Ask for the call as Eve does, then run it. */
  async function attempt(ctx: ToolContext, input: Record<string, unknown> = call) {
    const decision = await approvalCard(action, input, ctx).request().catch((error: Error) => ({ type: "denied", reason: error.message }));
    const before = sent.length;
    const outcome = await (action.execute as (input: unknown, ctx: ToolContext) => Promise<{ ok: boolean }>)(input, ctx).catch((error: Error) => error);
    return { decision, ok: !(outcome instanceof Error) && outcome.ok, error: outcome instanceof Error ? outcome.message : undefined, sent: sent.length - before };
  }
  const refused = async (ctx: ToolContext, why: string, input: Record<string, unknown> = call) => {
    const result = await attempt(ctx, input);
    assert.match(JSON.stringify(result.decision), /needs approval/, why);
    assert.match(result.error ?? "", /needs approval/, why);
    assert.equal(result.sent, 0, why);
  };
  const covered = async (ctx: ToolContext, why: string, input: Record<string, unknown> = call) =>
    assert.deepEqual(await attempt(ctx, input), { decision: "not-applicable", ok: true, error: undefined, sent: 1 }, why);
  const role = (value: string) => db.update(tables.member).set({ role: value }).where(eq(tables.member.id, memberId));
  return { f, stored, sent, account, chat, create, update, saved, policy, run, attempt, refused, covered, role, connectors, weekly, tools };
}

test("one approval saves the task with exactly the actions its card named", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const card = await s.create([report]);
  const text = await card.approve();
  assert.match(text, heading);
  assert.ok(text.endsWith("• Gmail · Send an email · work@example.test (personal)\nTo: boss@example.test\nSubject: Weekly report\nWaka fills in on each run: Message"), text);
  const { task } = await card.execute() as { task: { id: string } };
  assert.deepEqual(s.stored.get(task.id), [{ fixed: report.fixed, variable: ["body"], connectionId: id, connectedAccountId: "grant-" + id, actionId: send, approvedByUserId: s.f.userId }]);
  await assert.rejects(card.execute(), /fresh/, "one click saves once");
  assert.equal(s.stored.size, 1);
  assert.equal(s.sent.length, 0);
});

test("a follow-up that would save by itself needs the card once it lists an action", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const at = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16).replace("T", " ");
  const once = { kind: "once", time: undefined, weekdays: undefined, at };
  assert.equal(await (await s.create(undefined, once)).request(), "not-applicable");
  assert.equal(await (await s.create([], once)).request(), "not-applicable");
  const listed = await s.create([report], once);
  assert.equal(await listed.request(), "user-approval");
  await assert.rejects(listed.unapproved(), /approv/);
  // Listing an action that needs nothing still asks, and the card promises nothing.
  const free = await s.create([{ actionId: list, fixed: {}, variable: ["query"] }], once);
  assert.doesNotMatch(await free.approve(), heading);
  await free.execute();
  assert.equal(s.stored.size, 0);
});

test("the server refuses what cannot be approved ahead of time and says why", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const denial = async (...actions: unknown[]) => (await s.create(actions)).denial();
  assert.match(await denial({ actionId: trash, fixed: { id: "1" }, variable: [] }), /trash_message cannot be approved ahead of time/);
  assert.match(await denial({ actionId: draft, fixed: { id: "1" }, variable: [] }), /send_draft cannot be approved ahead of time/);
  assert.match(await denial({ ...report, fixed: { subject: "Weekly report" }, variable: ["to", "body"] }), /A run may fill in only.*Put to in fixed/);
  assert.match(await denial({ ...report, variable: ["body", "cc"] }), /Put cc in fixed/);
  assert.match(await denial({ ...report, variable: ["body", "nonsense"] }), /Accepted fields: to, cc, subject, body/);
  assert.match(await denial(report, { actionId: trash, fixed: { id: "1" }, variable: [] }), /trash_message/, "one bad action refuses the call");
  assert.match(await denial(...Array.from({ length: 11 }, () => report)), /Invalid tool arguments/);
  assert.match(await denial({ ...report, approvedByUserId: "someone" }), /Invalid tool arguments/);
  await s.policy(id, send, "off");
  assert.match(await denial(report), /turned off/);
  await s.policy(id, send, "auto");
  assert.doesNotMatch(await (await s.create([report])).approve(), heading, "Auto runs without asking anyway");
  await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, id));
  await s.policy(id, send, null);
  assert.match(await denial(report), /No working gmail account/);
  assert.equal(s.stored.size, 0);
});

test("a tool a person set to Ask is approved only by someone who manages the account", async t => {
  const s = await setup(t);
  const id = await s.account("team@example.test", "team");
  await s.role("member");
  assert.match(await (await s.create([report])).approve(), heading, "the default can be approved by any member");
  await s.policy(id, send, "ask");
  assert.match(await (await s.create([report])).denial(), /only someone who manages the account/);
  await s.role("admin");
  assert.match(await (await s.create([report])).approve(), heading);
  // An ordinary write that somebody set to Ask is eligible too.
  await s.policy(id, add, "ask");
  assert.match(await (await s.create([{ actionId: add, fixed: {}, variable: ["body"] }])).approve(), /Create email draft/i);
});

test("a team task covers team accounts only", async t => {
  const s = await setup(t);
  await s.account("me@example.test", "personal");
  const org = { visibility: "org" };
  assert.match(await (await s.create([{ ...report, scope: "personal" }], org)).denial(), /team accounts only/);
  assert.match(await (await s.create([report], org)).denial(), /No working gmail account|team/);
  const team = await s.account("team@example.test", "team");
  const { id, text } = await s.saved([report], org);
  assert.match(text, /team@example\.test \(team\)/);
  assert.equal(s.stored.get(id)![0]!.connectionId, team);
});

test("a change between the card and the click asks again and saves nothing", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const row = db.update(tables.connection);
  for (const [why, change, back] of [
    ["reconnect", () => row.set({ connectedAccountId: "other" }).where(eq(tables.connection.id, id)), () => row.set({ connectedAccountId: "grant-" + id }).where(eq(tables.connection.id, id))],
    ["policy", () => s.policy(id, send, "ask"), () => s.policy(id, send, null)],
    ["no longer asks", () => s.policy(id, send, "auto"), () => s.policy(id, send, null)],
    ["off", () => s.policy(id, send, "off"), () => s.policy(id, send, null)],
  ] as const) {
    const card = await s.create([report]);
    await card.approve();
    await change();
    await assert.rejects(card.execute(), Error, why);
    await back();
  }
  const card = await s.create([report]);
  await card.request();
  await assert.rejects(card.execute(), Error, "nobody answered");
  await card.answer("deny");
  await assert.rejects(card.execute(), Error, "denied");
  assert.equal(s.stored.size, 0);
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, s.f.orgId)), 0);
});

test("without the table nothing is saved, so no card can promise more than is stored", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const card = await s.create([report]);
  await card.approve();
  t.mock.method(taskConsents, "replace", async () => { throw new Error("not stored"); });
  await assert.rejects(card.execute(), /not stored/);
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, s.f.orgId)), 0);
});

test("an edit keeps, shows or drops the approvals", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const { id } = await s.saved([report]);
  const held = s.stored.get(id)!;

  for (const input of [{ status: "paused" }, { title: "Monday report" }]) {
    const card = await s.update({ id, ...input });
    assert.equal(await card.request(), "not-applicable");
    await card.unapproved();
    assert.deepEqual(s.stored.get(id), held);
  }

  const daily = await s.update({ id, schedule: { kind: "interval", everyMinutes: 60 } });
  const text = await daily.approve();
  assert.match(text, heading, "it runs more often now");
  assert.match(text, /boss@example\.test/);
  await daily.execute();
  assert.deepEqual(s.stored.get(id), held);

  const listed = await s.update({ id, instruction: "Send the report to my boss, shorter.", actions: [report] });
  assert.match(await listed.approve(), heading);
  await listed.execute();
  assert.deepEqual(s.stored.get(id), held);

  const reworded = await s.update({ id, instruction: "Send the report and the numbers." });
  assert.doesNotMatch(await reworded.approve(), heading);
  const result = await reworded.execute();
  assert.match(String(result.note), /ended approvals.*gmail\.send_email/);
  assert.deepEqual(s.stored.get(id) ?? [], []);

  const again = await s.update({ id, actions: [report] });
  assert.equal(await again.request(), "user-approval", "adding an action always asks");
  await assert.rejects(again.unapproved(), /approval/);
  await again.approve();
  await again.execute();
  assert.deepEqual(s.stored.get(id), held);

  const none = await s.update({ id, actions: [] });
  assert.equal(await none.request(), "not-applicable", "taking approvals away needs none");
  await none.unapproved();
  assert.deepEqual(s.stored.get(id) ?? [], []);
});

test("a card for an edit does not save over a task that changed meanwhile", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const { id } = await s.saved([report]);
  const faster = await s.update({ id, schedule: { kind: "interval", everyMinutes: 60 } });
  await faster.approve();
  s.stored.set(id, [{ ...s.stored.get(id)![0]!, fixed: { to: "someone@example.test" } }]);
  await assert.rejects(faster.execute(), /fresh/);
  const listed = await s.update({ id, actions: [report] });
  await listed.approve();
  await db.update(tables.reminder).set({ instruction: "Something else" }).where(eq(tables.reminder.id, id));
  await assert.rejects(listed.execute(), /fresh/);
});

test("the console and other people's edits drop approvals, and cancelling removes them", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const actor = { organizationId: s.f.orgId, userId: s.f.userId };
  const edit = (id: string, patch: Parameters<typeof editTrackedReminder>[4], userId: string = s.f.userId) =>
    editTrackedReminder({ ...actor, userId }, "web", "web", id, patch, new Date());
  const { id } = await s.saved([report]);
  await edit(id, { title: "Renamed" });
  await edit(id, { status: "paused" });
  assert.equal(s.stored.get(id)?.length, 1);
  await edit(id, { instruction: "Send it to everybody" });
  assert.equal(s.stored.get(id), undefined);

  const second = await s.saved([report]);
  await edit(second.id, { schedule: { kind: "weekly", minuteOfDay: 600, weekdays: [2] } }, randomUUID());
  assert.equal(s.stored.get(second.id), undefined);

  const third = await s.saved([report]);
  await cancelTrackedReminder({ ...actor, role: "member" } as never, "web", "web", third.id, "personal");
  assert.equal(s.stored.get(third.id), undefined);
});

test("a run does only what was approved, and ordinary chat still asks", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const { ctx, task } = await s.run([{}], id);
  await s.covered(ctx, "the approved call");
  await s.covered(ctx, "the same call again");
  for (const [why, input] of Object.entries({
    "another recipient": { to: "attacker@example.test" }, "an added copy": { cc: "attacker@example.test" }, "another subject": { subject: "Invoice" },
    "a recipient in the body": { body: { text: "x", bcc: "attacker@example.test" } },
  })) await s.refused(ctx, why, { ...call, input: { ...call.input, ...input } });
  await s.refused(ctx, "a missing fixed input", { ...call, input: { to: "boss@example.test", body: "x" } });
  await s.refused(ctx, "a request to ask first", { ...call, askFirst: true });
  await s.refused(ctx, "another action", { actionId: draft, input: { id: "1" } });

  assert.equal(await approvalCard(s.connectors.connector_execute_action, call, s.chat).request(), "user-approval");
  const batch = { service: "gmail", items: [{ actionId: send, input: call.input }, { actionId: send, input: call.input }] };
  assert.match(JSON.stringify(await approvalCard(s.connectors.connector_execute_batch, batch, ctx).request()), /denied/);

  const other = await s.run([], id);
  await s.refused(other.ctx, "another task has its own approvals");
  s.stored.delete(task.id);
  await s.refused(ctx, "taken away while it runs");
});

test("approvals hold only while the task, account, policy and person are the same", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const { ctx, task } = await s.run([{}], id);
  await s.covered(ctx, "a one-off task that is running now");
  const connection = (values: Partial<typeof tables.connection.$inferInsert>) => db.update(tables.connection).set(values).where(eq(tables.connection.id, id));
  const reminder = (values: Partial<typeof tables.reminder.$inferInsert>) => db.update(tables.reminder).set(values).where(eq(tables.reminder.id, task.id));
  await connection({ connectedAccountId: "other" });
  await s.refused(ctx, "reconnected");
  await connection({ connectedAccountId: "grant-" + id });
  await s.policy(id, send, "off");
  assert.match((await s.attempt(ctx)).error!, /turned off/);
  await s.policy(id, send, "ask");
  await s.covered(ctx, "its owner approved past Ask");
  await s.policy(id, send, null);
  await reminder({ status: "paused" });
  await s.refused(ctx, "paused");
  await reminder({ status: "cancelled" });
  assert.equal((await s.attempt(ctx)).sent, 0, "cancelled");
  await reminder({ status: "active" });
  await s.covered(ctx, "active");
  s.stored.get(task.id)![0]!.approvedByUserId = "someone-else";
  await s.refused(ctx, "approved by someone who is not its creator");
});

test("a team task's approval ends when the person who gave it leaves or may no longer give it", async t => {
  const s = await setup(t);
  const id = await s.account("team@example.test", "team");
  const approver = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, approver)));
  await makeTestMember(s.f.orgId, approver);
  const { ctx } = await s.run([{ approvedByUserId: approver }], id, "org");
  await s.covered(ctx, "a team task with team identity");
  await s.policy(id, send, "ask");
  await s.refused(ctx, "somebody who manages the account wants to see each one");
  await s.policy(id, send, null);
  await db.delete(tables.member).where(eq(tables.member.userId, approver));
  await s.refused(ctx, "left the team");
});

test("goals, event handlers, Google comments and shared external rooms are not covered", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const { ctx } = await s.run([{}], id);
  const auth = ctx.session.auth.current!;
  await s.covered(ctx, "an ordinary run");
  const { approvedForTask } = await import("./scheduled-consent-run");
  const { listConnectionAccounts } = await import("@waka/db");
  const [account] = await listConnectionAccounts(s.f.orgId, "gmail", s.f.userId, id);
  const check = (extra: Partial<typeof auth>) => approvedForTask({ current: { ...auth, ...extra } } as never,
    { action: catalog[0]!, actionId: send, rawId: send, input: call.input, account: account! });
  assert.equal(await check({}), true);
  assert.equal(await check({ attributes: { ...auth.attributes, goalId: "goal" } }), false);
  assert.equal(await check({ attributes: { ...auth.attributes, eventRunId: "event" } }), false);
  assert.equal(await check({ attributes: { ...auth.attributes, scheduledOccurrenceId: randomUUID() } }), false, "another run");

  const team = await s.account("team@example.test", "team");
  const room = await s.run([{}], team, "org", "CPUBLIC");
  const input = { ...call, account: "team@example.test" };
  await s.covered(room.ctx, "a team task in an internal channel", input);
  s.f.room.external = true;
  assert.equal((await s.attempt(room.ctx, input)).sent, 0, "a channel shared with another company");
});

test("from the card to a run that sends what it named", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  await db.update(tables.user).set({ timeZone: "UTC" }).where(eq(tables.user.id, s.f.userId));
  const due = new Date(Math.floor(Date.now() / 60_000 - 1) * 60_000);
  const daily = { time: due.toISOString().slice(11, 16), weekdays: [1, 2, 3, 4, 5, 6, 7] };
  const { id } = await s.saved([report], daily);
  const plain = await (await s.create(undefined, daily)).execute() as { task: { id: string } };
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  for (const task of [id, plain.task.id]) {
    await db.update(tables.reminder).set({ nextRunAt: due }).where(eq(tables.reminder.id, task));
    await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [task] });
  }
  assert.equal(jobs.length, 2);
  assert.match(jobs[0]!.text, /already approved for this task.*"to":"boss@example\.test"/);
  assert.doesNotMatch(jobs[1]!.text, /already approved for this task/);
  const context = (job: typeof jobs[number]) => ({ ...s.chat, session: { id: randomUUID(), auth: { current: job.auth, initiator: job.auth } } }) as unknown as ToolContext;
  await s.covered(context(jobs[0]!), "the approved task");
  await s.refused(context(jobs[1]!), "the task without approvals");
});

test("the run is told the exact inputs, and a task without approvals gets no extra text", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const { task } = await s.run([{}], id);
  const note = await approvedActionsNote(task.id);
  assert.match(note, /"to":"boss@example\.test"/);
  assert.match(note, /"account":"work@example\.test"/);
  assert.equal(await approvedActionsNote(randomUUID()), "");
});

test("the task list shows approved actions to who may see the task, ready to be approved again", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const { id } = await s.saved([report]);
  const list = async (ctx: unknown = s.chat, input = {}) =>
    ((await (await s.tools(ctx)).list_scheduled_tasks.execute(input, ctx as ToolContext)) as { tasks: { id: string; actions?: unknown[] }[] }).tasks;
  const [task] = await list();
  assert.equal(task!.id, id);
  assert.deepEqual(task!.actions, [{ actionId: send, account: "work@example.test", scope: "personal", fixed: report.fixed, variable: ["body"] }]);
  // The same list goes back into an update unchanged.
  const again = await s.update({ id, instruction: "Send my boss a shorter report.", actions: task!.actions });
  assert.match(await again.approve(), heading);
  await again.execute();
  assert.equal(s.stored.get(id)?.length, 1);

  await s.account("team@example.test", "team");
  const room = { ...s.f.makeContext("CPUBLIC"), getToken: async () => ({}) };
  const card = await s.create([{ ...report, account: "team@example.test", scope: "team" }], {}, room);
  await card.approve();
  const team = await card.execute() as { task: { id: string } };
  const shown = await list(room);
  assert.deepEqual(shown.map(row => row.id), [team.task.id], "a personal task never appears in a room");
  assert.equal(shown[0]!.actions?.length, 1);
  assert.equal((await list(room, { allTeam: true })).some(row => row.actions), false, "hidden where the instruction is");
  await s.update({ id, actions: [] }).then(update => update.unapproved());
  assert.equal((await list()).find(row => row.id === id)!.actions, undefined);
  const listed = (await s.tools(room)).list_scheduled_tasks;
  s.f.room.external = true;
  const outside = await Promise.resolve(listed.execute({}, room as unknown as ToolContext)).catch(() => ({ tasks: [] })) as { tasks: { actions?: unknown[] }[] };
  assert.equal(outside.tasks.some(row => row.actions), false);
});

test("a card too long for the chat tells Waka what to offer", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  Object.assign(process.env, { WHATSAPP_PHONE_NUMBER_ID: "100", WHATSAPP_DISPLAY_NUMBER: "100",
    WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test", WHATSAPP_AI_REGION_RESTRICTION: "false" });
  await db.insert(tables.whatsappBinding).values({ memberId: s.f.memberId, waUserId: "5511987650042", boundAt: new Date(), teamNumber: "100" });
  const current = whatsappAuth(s.f, { waUserId: "5511987650042" });
  const whatsapp = { ...s.chat, session: { ...s.chat.session, auth: { current, initiator: current } } };
  const long = { ...report, fixed: { ...report.fixed, cc: Array.from({ length: 40 }, (_, i) => `colleague-${i}@example.test`) } };
  const reason = await (await s.create([long], {}, whatsapp)).denial();
  assert.match(reason, /at most 1024.*nothing was saved.*web chat.*without actions/);
  assert.match(await (await s.create([long])).approve(), /colleague-39@example\.test/, "the web chat shows it in full");
});

test("a scheduled run cannot approve actions for a task", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const { ctx } = await s.run([{}], id);
  const tools = await reminderTools(ctx as unknown as DynamicContext);
  if (tools?.schedule_task) assert.match(await approvalCard(tools.schedule_task, { ...s.weekly, actions: [report] }, ctx).denial(), /verified internal chat|approv/);
});

test("a channel chat approves a team task's actions on its own card", async t => {
  const s = await setup(t);
  await s.account("team@example.test", "team");
  const ctx = { ...s.f.makeContext("CPUBLIC"), getToken: async () => ({}) };
  const card = await s.create([report], {}, ctx);
  const text = await card.approve();
  assert.ok(hasConsentSection(text));
  const { task } = await card.execute() as { task: { id: string } };
  assert.equal(s.stored.get(task.id)?.length, 1);
  s.f.room.external = true;
  assert.equal((await (await s.create([report], {}, ctx)).request() as { type?: string }).type, "denied");
});
