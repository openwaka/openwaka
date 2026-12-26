import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import type { DynamicContext, ToolContext } from "eve/tools";
import { createReminder, db, ensureChat, setConnectionToolPolicy, tables, transaction, webThreadId, type ToolPolicyMode } from "@waka/db";
import { makeTestMember, makeTestUser } from "@waka/db/testing";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import type { ApprovalMode } from "../../lib/approval-mode";
import { getReminderDetailForOrg, updateReminderForOrg } from "../../lib/api/reminders-api";
import { listTaskApprovals, revokeTaskApproval } from "../../lib/api/task-approvals";
import { setApprovalMode } from "../../lib/api/team-settings";
import { cancelTrackedReminder, editTrackedReminder } from "../../lib/reminder-analytics";
import { connectorTools } from "../tools/connectors";
import { reminderTools } from "../tools/reminders";
import { approvalCard } from "./approval-fixture";
import { hasConsentSection } from "./scheduled-consent-copy";
import { approvedActionsNote } from "./scheduled-consent-run";
import { readTaskConsents, replaceTaskConsents, type TaskConsent } from "./scheduled-consent-store";
import { dispatchDueReminders } from "./scheduled-run";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

const send = "gmail.send_email", list = "gmail.list_messages", add = "gmail.create_email_draft", trash = "gmail.trash_message", draft = "gmail.send_draft";
const append = "googlesheets.spreadsheets_values_append", sheet = "googlesheets.add_sheet";
const object = (names: string[]) => ({ type: "object", properties: Object.fromEntries(names.map(name => [name, {}])), additionalProperties: false });
const catalog = [
  { actionId: send, service: "gmail", operationType: "write", displayName: "Send email", inputSchema: object(["to", "cc", "subject", "body"]) },
  { actionId: draft, service: "gmail", operationType: "write", displayName: "Send draft", inputSchema: object(["id"]) },
  { actionId: list, service: "gmail", operationType: "read", inputSchema: object(["query"]) },
  { actionId: add, service: "gmail", operationType: "write", displayName: "Create email draft", inputSchema: object(["to", "body"]) },
  { actionId: trash, service: "gmail", operationType: "destructive", inputSchema: object(["id"]) },
  { actionId: append, service: "googlesheets", operationType: "write", displayName: "Append rows", inputSchema: object(["spreadsheetId", "range", "values"]) },
  { actionId: sheet, service: "googlesheets", operationType: "write", displayName: "Add sheet", inputSchema: object(["spreadsheetId", "title"]) },
];
const report = { actionId: send, fixed: { to: "boss@example.test", subject: "Weekly report" }, variable: ["body"] };
const call = { actionId: send, input: { to: "boss@example.test", subject: "Weekly report", body: "All good" } };
const orders = { actionId: append, fixed: { spreadsheetId: "sales" }, variable: ["range", "values"] };
const addOrders = { actionId: append, input: { spreadsheetId: "sales", range: "A1", values: [["Lamp", 40]] } };
const heading = /After you approve, this task will do the following without asking again, possibly more than once per run:/;
const { ContextContainer, contextStorage } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#context/container.js");
after(() => db.$client.end());

async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  const { orgId, userId, memberId } = f;
  Object.assign(process.env, { OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture", OOMOL_PROJECT_ID: "fixture",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test" });
  const held = readTaskConsents;
  const hold = (id: string, consents: TaskConsent[]) => transaction(tx => replaceTaskConsents({ id, organizationId: orgId }, consents, tx));
  /** Every approval of this team. */
  const rows = () => db.$count(tables.reminderToolConsent, eq(tables.reminderToolConsent.organizationId, orgId));
  const sent: unknown[] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (!String(url).includes("connector.example.test") && !String(url).endsWith("/mcp")) return fetch(url, options);
    if (String(url).includes("/v1/actions?")) return Response.json({ data: catalog.map(({ actionId: id, ...action }) => ({ id, ...action })) });
    if (String(url).endsWith("/mcp")) {
      const rpc = JSON.parse(String(options.body)), id = rpc.params.arguments.actionId;
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: id ? { action: catalog.find(item => item.actionId === id) } : { actions: catalog } } });
    }
    sent.push(JSON.parse(String(options.body)));
    return Response.json({ data: { output: { ok: true } } });
  });
  async function account(label: string, scope: "personal" | "team", owner = memberId, provider = "gmail") {
    const id = randomUUID();
    await db.insert(tables.connection).values({
      id, organizationId: orgId, provider, accountLabel: label, status: "active", connectedAccountId: "grant-" + id,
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
  const mode = (mode: ApprovalMode) => setApprovalMode({ organizationId: orgId, userId, role: "admin" }, mode);
  /** Saves a task from its card and takes the run that the scheduler starts for it. */
  async function fromCard(actions: unknown[]) {
    await db.update(tables.user).set({ timeZone: "UTC" }).where(eq(tables.user.id, userId));
    const due = new Date(Math.floor(Date.now() / 60_000 - 1) * 60_000);
    const { id, text } = await saved(actions, { time: due.toISOString().slice(11, 16), weekdays: [1, 2, 3, 4, 5, 6, 7] });
    await db.update(tables.reminder).set({ nextRunAt: due }).where(eq(tables.reminder.id, id));
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [id] });
    const { auth, text: trigger } = jobs[0]!;
    return { id, text, trigger, ctx: { ...chat, session: { id: randomUUID(), auth: { current: auth, initiator: auth } } } as unknown as ToolContext };
  }
  /** A real scheduled run of a task that holds these consents. */
  async function run(consents: Partial<TaskConsent>[], connectionId: string, visibility: "personal" | "org" = "personal", target = "web") {
    const { ctx, task } = await scheduledToolsContext(f, target, visibility);
    await hold(task.id, consents.map(consent => ({ connectionId, connectedAccountId: "grant-" + connectionId, actionId: send, approvedByUserId: userId,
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
  return { f, held, hold, rows, sent, account, chat, create, update, saved, policy, mode, fromCard, run, attempt, refused, covered, role, connectors, weekly, tools };
}

test("one approval saves the task with exactly the actions its card named", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const card = await s.create([report]);
  const text = await card.approve();
  assert.match(text, heading);
  assert.ok(text.endsWith("• Gmail · Send an email · work@example.test (personal)\nTo: boss@example.test\nSubject: Weekly report\nWaka fills in on each run: Message"), text);
  const { task } = await card.execute() as { task: { id: string } };
  assert.deepEqual(await s.held(task.id), [{ fixed: report.fixed, variable: ["body"], connectionId: id, connectedAccountId: "grant-" + id, actionId: send, approvedByUserId: s.f.userId }]);
  await assert.rejects(card.execute(), /fresh/, "one click saves once");
  assert.equal(await s.rows(), 1);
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
  assert.equal(await s.rows(), 0);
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
  assert.equal(await s.rows(), 0);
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
  assert.equal((await s.held(id))[0]!.connectionId, team);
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
  assert.equal(await s.rows(), 0);
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, s.f.orgId)), 0);
});

test("a task and its approvals are saved together or not at all", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  // jsonb cannot hold this character, so the insert fails after the task was written.
  const card = await s.create([{ ...report, fixed: { ...report.fixed, subject: "Weekly\u0000report" } }]);
  await card.approve();
  await assert.rejects(card.execute());
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, s.f.orgId)), 0);
  const task = await s.saved([report]);
  const held = await s.held(task.id);
  const edit = await s.update({ id: task.id, instruction: "Send it shorter.", actions: [{ ...report, fixed: { to: "boss@example.test", subject: "\u0000" } }] });
  await edit.approve();
  await assert.rejects(edit.execute());
  assert.deepEqual(await s.held(task.id), held);
  assert.equal((await db.query.reminder.findFirst({ where: { id: task.id } }))!.instruction, s.weekly.instruction);
  assert.equal(held[0]!.connectionId, id);
});

test("an edit keeps, shows or drops the approvals", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const { id } = await s.saved([report]);
  const held = await s.held(id);

  for (const input of [{ status: "paused" }, { title: "Monday report" }]) {
    const card = await s.update({ id, ...input });
    assert.equal(await card.request(), "not-applicable");
    await card.unapproved();
    assert.deepEqual(await s.held(id), held);
  }

  const daily = await s.update({ id, schedule: { kind: "interval", everyMinutes: 60 } });
  const text = await daily.approve();
  assert.match(text, heading, "it runs more often now");
  assert.match(text, /boss@example\.test/);
  const row = () => db.query.reminderToolConsent.findFirst({ where: { reminderId: id }, columns: { id: true, approvedAt: true } });
  const approvedAt = new Date("2026-12-01T09:00:00Z");
  await db.update(tables.reminderToolConsent).set({ approvedAt }).where(eq(tables.reminderToolConsent.reminderId, id));
  const original = await row();
  await daily.execute();
  assert.deepEqual(await s.held(id), held);
  assert.deepEqual(await row(), original, "the approval that stays is the one given then");

  const listed = await s.update({ id, instruction: "Send the report to my boss, shorter.", actions: [report] });
  assert.match(await listed.approve(), heading);
  await listed.execute();
  assert.deepEqual(await s.held(id), held);
  assert.ok((await row())!.approvedAt > approvedAt, "listed again and approved now");

  const reworded = await s.update({ id, instruction: "Send the report and the numbers." });
  assert.doesNotMatch(await reworded.approve(), heading);
  const result = await reworded.execute();
  assert.match(String(result.note), /ended approvals.*gmail\.send_email/);
  assert.deepEqual(await s.held(id), []);

  const again = await s.update({ id, actions: [report] });
  assert.equal(await again.request(), "user-approval", "adding an action always asks");
  await assert.rejects(again.unapproved(), /approval/);
  await again.approve();
  await again.execute();
  assert.deepEqual(await s.held(id), held);

  const none = await s.update({ id, actions: [] });
  assert.equal(await none.request(), "not-applicable", "taking approvals away needs none");
  await none.unapproved();
  assert.deepEqual(await s.held(id), []);
});

test("a member who may only pause a teammate's task cannot change its approved actions", async t => {
  const s = await setup(t);
  await s.account("team@example.test", "team");
  const { id } = await s.saved([report], { visibility: "org" });
  const held = await s.held(id);
  const userId = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, userId)));
  await makeTestMember(s.f.orgId, userId);
  const memberId = `m-${s.f.orgId}-${userId}`;
  const threadId = webThreadId(memberId);
  await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: s.f.orgId, chatType: "p2p" });
  const current = memberAuth("waka-web", { orgId: s.f.orgId, userId, memberId }, { webThreadId: threadId });
  const chat = { ...s.chat, session: { ...s.chat.session, auth: { current, initiator: current } }, channel: { metadata: { threadId } } };
  const update = async (input: Record<string, unknown>) => approvalCard((await s.tools(chat)).update_scheduled_task, { id, ...input }, chat);
  const other = { ...report, fixed: { to: "someone@example.test", subject: "Weekly report" } };
  for (const input of [{ actions: [] }, { status: "paused", actions: [] }, { status: "paused", actions: [other] }]) {
    const card = await update(input);
    assert.match(await card.denial(), /This task is unchanged/, JSON.stringify(input));
    await assert.rejects(card.unapproved(), /This task is unchanged/, JSON.stringify(input));
    assert.deepEqual(await s.held(id), held);
  }
  assert.equal((await db.query.reminder.findFirst({ where: { id } }))!.status, "active");
  // An admin who loses the role between the card and the save is stopped by the check on the locked row.
  const setRole = (role: string) => db.update(tables.member).set({ role }).where(eq(tables.member.id, memberId));
  await setRole("admin");
  const late = await update({ status: "paused", actions: [other] });
  await late.approve();
  await setRole("member");
  await assert.rejects(late.execute(), /unchanged|not found/);
  assert.deepEqual(await s.held(id), held);
  const pause = await update({ status: "paused" });
  assert.equal(await pause.request(), "not-applicable");
  await pause.unapproved();
  assert.deepEqual(await s.held(id), held, "pausing itself stays possible and keeps them");
});

test("saving the console's form with the same schedule keeps the approvals", async t => {
  const s = await setup(t);
  await s.account("team@example.test", "team");
  const userId = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, userId)));
  await makeTestMember(s.f.orgId, userId);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, userId));
  const admin = { organizationId: s.f.orgId, userId, role: "admin", source: "web" } as unknown as Parameters<typeof updateReminderForOrg>[0];
  const at = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 16).replace("T", " ");
  const none = { time: undefined, weekdays: undefined };
  for (const schedule of [{}, { ...none, kind: "once", at }, { kind: "monthly", weekdays: undefined, dayOfMonth: 3 }, { ...none, kind: "interval", everyMinutes: 60 }]) {
    const { id } = await s.saved([report], { visibility: "org", ...schedule });
    const task = (await getReminderDetailForOrg(admin, id))!;
    const save = (more: object) => updateReminderForOrg(admin, id, { title: task.title, instruction: task.instruction, schedule: task.schedule, ...more });
    assert.equal((await save({ title: "Renamed" })).ok, true);
    assert.equal((await s.held(id)).length, 1, task.schedule!.kind);
    assert.equal((await save({ schedule: { kind: "weekly", time: "10:30", weekdays: [2] } })).ok, true);
    assert.deepEqual(await s.held(id), [], task.schedule!.kind);
  }
});

test("a person's edit keeps what an admin approved", async t => {
  const s = await setup(t);
  const account = await s.account("team@example.test", "team");
  const { id } = await s.saved([report], { visibility: "org" });
  const admin = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, admin)));
  await makeTestMember(s.f.orgId, admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  await s.hold(id, [{ ...(await s.held(id))[0]!, approvedByUserId: admin }]);
  await s.policy(account, send, "ask");
  await s.role("member");
  await (await s.update({ id, status: "paused" })).unapproved();
  const [before] = await db.select().from(tables.reminderToolConsent).where(eq(tables.reminderToolConsent.reminderId, id));
  const resume = await s.update({ id, status: "active" });
  assert.match(await resume.approve(), heading);
  await resume.execute();
  assert.deepEqual(await db.select().from(tables.reminderToolConsent).where(eq(tables.reminderToolConsent.reminderId, id)), [before], "still the admin's, from when the admin approved");
});

test("a room with outsiders never hears what a task was approved to do", async t => {
  const s = await setup(t);
  await s.account("team@example.test", "team");
  const room = { ...s.f.makeContext("CPUBLIC"), getToken: async () => ({}) };
  const card = await s.create([report], {}, room);
  await card.approve();
  const { task: { id } } = await card.execute() as { task: { id: string } };
  s.f.room.external = true;
  // The property mock of slackWorkspace restores the environment.
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = s.f.orgId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: s.f.orgId, slackTeamId: room.channel.metadata.teamId, slackChannelId: "CPUBLIC", allowExternalPrompt: true, threadReplyMode: "auto",
  });
  const edit = async (input: Record<string, unknown>) => {
    const update = await approvalCard((await s.tools(room)).update_scheduled_task, { id, ...input }, room);
    const text = await update.approve();
    return JSON.stringify([text, await update.execute()]);
  };
  const held = await s.held(id);
  const silent = /boss@example\.test|Weekly report|gmail/;
  const moved = await edit({ schedule: { kind: "weekly", time: "11:00", weekdays: [3] } });
  assert.doesNotMatch(moved, silent);
  assert.equal((await s.held(id)).length, 1, "the person who approved them moved the task");
  const reworded = await edit({ instruction: "Send the numbers." });
  assert.match(reworded, /ended approvals/);
  assert.doesNotMatch(reworded, silent);
  assert.deepEqual(await s.held(id), []);
  // Moved by someone who did not approve them: what the note says is what was saved.
  const other = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, other)));
  await makeTestMember(s.f.orgId, other);
  await s.hold(id, held.map(consent => ({ ...consent, approvedByUserId: other })));
  const reposted: string = await contextStorage.run(new ContextContainer(), () => edit({ slackChannel: "current" }));
  assert.match(reposted, /ended approvals/);
  assert.doesNotMatch(reposted, silent);
  assert.deepEqual(await s.held(id), []);
});

test("a card for an edit does not save over a task that changed meanwhile", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const { id } = await s.saved([report]);
  const faster = await s.update({ id, schedule: { kind: "interval", everyMinutes: 60 } });
  await faster.approve();
  await s.hold(id, [{ ...(await s.held(id))[0]!, fixed: { to: "someone@example.test" } }]);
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
  assert.equal((await s.held(id)).length, 1);
  await edit(id, { instruction: "Send it to everybody" });
  assert.deepEqual(await s.held(id), []);

  const second = await s.saved([report]);
  await edit(second.id, { schedule: { kind: "weekly", minuteOfDay: 600, weekdays: [2] } }, randomUUID());
  assert.deepEqual(await s.held(second.id), []);

  const third = await s.saved([report]);
  await cancelTrackedReminder({ ...actor, role: "member" } as never, "web", "web", third.id, "personal");
  assert.deepEqual(await s.held(third.id), []);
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
  await s.hold(task.id, []);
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
  const someone = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, someone)));
  await makeTestMember(s.f.orgId, someone);
  await s.hold(task.id, [{ ...(await s.held(task.id))[0]!, approvedByUserId: someone }]);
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

test("disconnecting removes an approval, and a reconnected account needs a new one", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  const kept = await s.account("other@example.test", "personal");
  const { id: task } = await s.saved([{ ...report, account: "work@example.test" }, { ...report, account: "other@example.test" }]);
  assert.deepEqual((await s.held(task)).map(consent => consent.connectionId), [id, kept], "in the order of the card");
  await db.delete(tables.connection).where(eq(tables.connection.id, id));
  assert.deepEqual((await s.held(task)).map(consent => consent.connectionId), [kept]);
  await db.update(tables.connection).set({ connectedAccountId: "again" }).where(eq(tables.connection.id, kept));
  const card = await s.update({ id: task, schedule: { kind: "interval", everyMinutes: 60 } });
  assert.doesNotMatch(await card.approve(), heading, "an approval that no longer counts is not promised again");
  await card.execute();
  assert.equal(await s.rows(), 0);
});

test("two edits at once never leave approvals on an instruction they were not given for", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  for (let round = 0; round < 4; round++) {
    const { id } = await s.saved([report], { title: `Report ${round}` });
    const more = await s.update({ id, actions: [{ ...report, variable: ["body", "subject"], fixed: { to: "boss@example.test" } }] });
    const reworded = await s.update({ id, instruction: "Send everything you find." });
    await more.approve();
    await reworded.approve();
    const results = await Promise.allSettled(round % 2 ? [more.execute(), reworded.execute()] : [reworded.execute(), more.execute()]);
    assert.ok(results.some(result => result.status === "fulfilled"));
    const task = await db.query.reminder.findFirst({ where: { id } });
    if (task!.instruction !== s.weekly.instruction) assert.deepEqual(await s.held(id), [], `round ${round}`);
  }
});

test("analytics count approvals and approved steps, never what they contain", async t => {
  const s = await setup(t);
  const account = await s.account("work@example.test", "personal");
  const events = captureProductEvents(t);
  const all: unknown[] = [];
  const next = async () => {
    const sent = await events.next();
    all.push(sent);
    return [sent.event, ownProperties(sent)] as const;
  };
  const card = await s.create([report]);
  await card.approve();
  await events.none();
  const { task } = await card.execute() as { task: { id: string } };
  const [created, properties] = await next();
  assert.deepEqual([created, properties.approved_action_count, properties.org_id], ["waka_scheduled_task_created", 1, s.f.orgId]);
  await assert.rejects(card.execute());
  await events.none();
  const change = async (input: Record<string, unknown>, approve = false) => {
    const edit = await s.update({ id: task.id, ...input });
    if (approve) await edit.approve();
    await (approve ? edit.execute() : edit.unapproved());
  };
  for (const [input, approve, group, count] of [
    [{ title: "Renamed" }, false, "content", 1], [{ actions: [] }, false, "approvals", 0], [{ actions: [report] }, true, "approvals", 1],
    [{ instruction: "Something else." }, true, "multiple", 0],
  ] as const) {
    await change(input, approve);
    const [event, sent] = await next();
    assert.deepEqual([event, sent.change_group, sent.approved_action_count], ["waka_scheduled_task_changed", group, count]);
  }
  await change({ actions: [] });
  await events.none();

  const { ctx } = await s.run([{}], account);
  await s.covered(ctx, "an approved step");
  const [finished, step] = await next();
  assert.deepEqual([finished, step.outcome, step.task_approved], ["waka_connector_action_finished", "success", true]);
  await s.refused(ctx, "another recipient", { ...call, input: { ...call.input, to: "attacker@example.test" } });
  await events.none();
  await s.policy(account, send, "auto");
  await s.covered(ctx, "a step that needs no approval");
  assert.equal((await next())[1].task_approved, undefined);
  assert.doesNotMatch(JSON.stringify(all), /example\.test|Weekly|Report|gmail/);

  await s.policy(account, send, null);
  process.env.POSTHOG_KEY = "";
  await change({ actions: [report] }, true);
  assert.equal((await s.held(task.id)).length, 1, "saved without analytics");
  await events.none();
});

test("a copy of a task starts without its approvals", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const { id } = await s.saved([report]);
  const task = (await db.query.reminder.findFirst({ where: { id } }))!;
  const copy = await createReminder({
    organizationId: task.organizationId, createdByUserId: task.createdByUserId, chatId: task.chatId, title: task.title, instruction: task.instruction,
    visibility: "personal", timeZone: task.timeZone, schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  assert.deepEqual(await s.held(copy.id), []);
  assert.equal((await s.held(id)).length, 1);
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
  const note = await approvedActionsNote(s.f.orgId, task.id);
  assert.match(note, /"to":"boss@example\.test"/);
  assert.match(note, /"account":"work@example\.test"/);
  assert.equal(await approvedActionsNote(s.f.orgId, randomUUID()), "");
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
  assert.equal((await s.held(id)).length, 1);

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
  assert.equal((await s.held(task.id)).length, 1);
  s.f.room.external = true;
  assert.equal((await (await s.create([report], {}, ctx)).request() as { type?: string }).type, "denied");
});

test("the task page shows what was approved and takes one approval away", async t => {
  const s = await setup(t);
  const account = await s.account("team@example.test", "team");
  await s.policy(account, add, "ask");
  await s.role("admin");
  const { id } = await s.saved([report, { actionId: add, fixed: {}, variable: ["body"] }], { visibility: "org" });
  await s.role("member");
  const creator = { organizationId: s.f.orgId, userId: s.f.userId, role: "member" };
  const other = await makeTestUser();
  t.after(() => db.delete(tables.user).where(eq(tables.user.id, other)));
  await makeTestMember(s.f.orgId, other);
  const teammate = { organizationId: s.f.orgId, userId: other, role: "member" };
  const list = async (actor: { organizationId: string; userId: string; role: string } = creator, locale: "en" | "zh" = "en") => (await listTaskApprovals(actor, id, locale))!;

  const [mail, draftStep, ...more] = await list(teammate);
  assert.equal(more.length, 0);
  assert.equal(mail!.title, "Gmail · Send an email · team@example.test (team)");
  assert.deepEqual(mail!.details, ["To: boss@example.test", "Subject: Weekly report", "Waka fills in on each run: Message"]);
  assert.deepEqual([mail!.approvedBy, mail!.state], ["Member", "approved"]);
  assert.ok(Math.abs(Date.now() - Date.parse(mail!.approvedAt)) < 60_000);
  assert.match(draftStep!.title, /Create email draft/i, "named by the service's own tool");
  assert.equal(draftStep!.state, "ended", "set to Ask, and the person who approved no longer manages the account");
  assert.match((await list(creator, "zh"))[0]!.details[0]!, /^发送给：/);

  assert.equal(await revokeTaskApproval(teammate, id, mail!.id), "forbidden");
  const second = await s.saved([report], { visibility: "org" });
  assert.equal(await revokeTaskApproval(creator, second.id, mail!.id), "not_found", "the approval of another task");
  assert.equal((await list()).length, 2);
  const events = captureProductEvents(t);
  assert.equal(await revokeTaskApproval(creator, id, mail!.id), "revoked");
  const sent = await events.next(), properties = ownProperties(sent);
  assert.deepEqual([sent.event, properties.change_group, properties.approved_action_count], ["waka_scheduled_task_changed", "approvals", 1]);
  assert.deepEqual((await list()).map(row => row.id), [draftStep!.id]);
  assert.equal(await revokeTaskApproval(creator, id, mail!.id), "not_found", "already gone");
  await events.none();

  await db.update(tables.connection).set({ connectedAccountId: "again" }).where(eq(tables.connection.id, account));
  assert.equal((await listTaskApprovals(creator, second.id, "en"))![0]!.state, "ended", "connected again");

  const personal = await s.account("me@example.test", "personal");
  const own = await s.saved([{ ...report, account: "me@example.test", scope: "personal" }]);
  assert.equal((await s.held(own.id))[0]!.connectionId, personal);
  assert.equal(await listTaskApprovals({ ...teammate, role: "admin" }, own.id, "en"), null, "a personal task is its creator's");
  assert.equal(await revokeTaskApproval({ ...teammate, role: "admin" }, own.id, (await s.held(own.id))[0]!.connectionId), "not_found");
});

test("the task page says what a run really does with an approved step", async t => {
  const s = await setup(t);
  const account = await s.account("team@example.test", "team");
  await s.role("admin");
  const { ctx, task } = await s.run([{}], account, "org");
  const actor = { organizationId: s.f.orgId, userId: s.f.userId, role: "admin" };
  const state = async () => (await listTaskApprovals(actor, task.id, "en"))!.map(row => row.state);
  const connection = (values: Partial<typeof tables.connection.$inferInsert>) => db.update(tables.connection).set(values).where(eq(tables.connection.id, account));

  assert.deepEqual(await state(), ["approved"]);
  await s.covered(ctx, "approved");

  await connection({ ownerMemberId: s.f.memberId });
  assert.deepEqual(await state(), ["ended"], "a team task cannot use an account that became personal");
  assert.equal((await s.attempt(ctx)).sent, 0);
  await connection({ ownerMemberId: null });

  await s.policy(account, send, "off");
  assert.deepEqual(await state(), ["ended"]);
  assert.equal((await s.attempt(ctx)).sent, 0);

  await s.policy(account, send, "auto");
  await connection({ connectedAccountId: "again" });
  assert.deepEqual(await state(), ["automatic"], "connected again, but the tool does not ask");
  await s.covered(ctx, "Auto needs no approval");
  await s.policy(account, send, null);
  assert.deepEqual(await state(), ["ended"], "connected again");
  await s.refused(ctx, "connected again");
  await connection({ connectedAccountId: "grant-" + account });

  await s.policy(account, send, "auto");
  assert.equal(await revokeTaskApproval(actor, task.id, (await listTaskApprovals(actor, task.id, "en"))![0]!.id), "revoked");
  await s.covered(ctx, "revoked, and the tool still runs without asking");

  // Adding a draft asks only while its tool is set to Ask, so clearing that setting makes it automatic.
  await s.hold(task.id, [{ connectionId: account, connectedAccountId: "grant-" + account, actionId: add, approvedByUserId: s.f.userId, fixed: {}, variable: ["body"] }]);
  assert.deepEqual(await state(), ["automatic"]);
  await s.policy(account, add, "ask");
  assert.deepEqual(await state(), ["approved"]);
});

test("Autonomous sends an ordinary message in chat, still lists it on a task's card, and the run sends it", async t => {
  const s = await setup(t);
  const id = await s.account("work@example.test", "personal");
  await s.mode("autonomous");
  const decisions: string[] = [];
  t.mock.method(console, "info", (line: string) => {
    if (line.startsWith('{"event":"connector.decision"')) decisions.push(JSON.parse(line).outcome);
  });
  process.env.WAKA_MODEL_BASE_URL = "https://local.example.test";
  const chat = approvalCard(s.connectors.connector_execute_action, call, s.chat);
  assert.equal(await contextStorage.run(new ContextContainer(), chat.request), "not-applicable", "nothing to approve in this chat");
  delete process.env.WAKA_MODEL_BASE_URL;
  const { text, trigger, ctx } = await s.fromCard([report]);
  assert.match(text, heading);
  assert.match(text, /To: boss@example\.test/);
  assert.match(trigger, /already approved for this task.*"to":"boss@example\.test"/);
  await s.covered(ctx, "the approved message");
  await s.refused(ctx, "another recipient", { ...call, input: { ...call.input, to: "someone@example.test" } });
  await s.refused((await s.run([], id)).ctx, "a task without the approval");
  assert.deepEqual(decisions, ["fallback_auto"], "neither the task card nor its run requested another decision");
});

test("Strict lists a change that sends nothing on a task's card, and the run makes it", async t => {
  const s = await setup(t);
  const id = await s.account("Sales", "personal", undefined, "googlesheets");
  await s.account("work@example.test", "personal");
  assert.doesNotMatch(await (await s.create([orders])).approve(), heading, "runs without asking on Standard");
  await s.mode("strict");
  const { text, ctx } = await s.fromCard([orders, report]);
  assert.match(text, heading);
  assert.match(text, /Google ?Sheets · Append rows · Sales \(personal\)/i);
  await s.covered(ctx, "the approved change", addOrders);
  await s.covered(ctx, "an approved message, as on Standard");
  await s.refused(ctx, "another spreadsheet", { ...addOrders, input: { ...addOrders.input, spreadsheetId: "payroll" } });
  const plain = await s.run([], id);
  await s.refused(plain.ctx, "a task from before the switch", addOrders);
  assert.doesNotMatch(await (await s.create([{ actionId: add, fixed: {}, variable: ["body"] }])).approve(), heading, "a message draft does not ask");
  assert.match(await (await s.create([{ actionId: sheet, fixed: { spreadsheetId: "sales" }, variable: ["title"] }])).denial(), /add_sheet cannot be approved ahead of time/);
});

test("Manual approves nothing ahead of time, when a task is created and when it is changed", async t => {
  const s = await setup(t);
  const account = await s.account("work@example.test", "personal");
  const { id } = await s.saved([report]);
  const held = await s.held(id);
  const early = await s.create([report]);
  await early.approve();
  await s.mode("manual");
  const reason = /gmail\.send_email was not approved: the team's approval mode is Manual.*set this tool to Auto on the account, or leave the action out/;
  await assert.rejects(early.execute(), reason, "the mode changed between the card and the click");
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.organizationId, s.f.orgId)), 1);
  assert.match(await (await s.create([report])).denial(), reason);
  assert.match(await (await s.create([{ actionId: add, fixed: {}, variable: ["body"] }])).denial(), /create_email_draft was not approved.*Manual/, "drafts ask too");
  for (const input of [{ actions: [report] }, { instruction: "Send it shorter.", actions: [report] }]) assert.match(await (await s.update({ id, ...input })).denial(), reason);
  await s.policy(account, send, "ask");
  assert.match(await (await s.create([report])).denial(), reason, "Ask always asks");

  // A tool set to Auto needs no approval, in every mode.
  await s.policy(account, send, "auto");
  const { text, ctx } = await s.fromCard([report]);
  assert.doesNotMatch(text, heading);
  await s.covered(ctx, "Auto runs on Manual");
  await s.policy(account, send, null);

  // An edit without a card leaves the stored approval alone. One with a card does not promise it again.
  await (await s.update({ id, title: "Monday report" })).unapproved();
  assert.deepEqual(await s.held(id), held);
  const daily = await s.update({ id, schedule: { kind: "interval", everyMinutes: 60 } });
  assert.doesNotMatch(await daily.approve(), heading);
  assert.match(String((await daily.execute()).note), /ended approvals.*gmail\.send_email.*approval mode is Manual/);
  assert.deepEqual(await s.held(id), []);
});

test("an approval given in another mode does not count while the team is on Manual, and counts again afterwards", async t => {
  const s = await setup(t);
  await s.account("work@example.test", "personal");
  const { id, ctx } = await s.fromCard([report]);
  const listed = async () => ((await (await s.tools()).list_scheduled_tasks.execute({}, s.chat as unknown as ToolContext)) as { tasks: { id: string; actions?: unknown[] }[] })
    .tasks.find(task => task.id === id)!.actions?.length;
  for (const [mode, counts] of [["standard", true], ["manual", false], ["strict", true], ["manual", false], ["autonomous", true], ["standard", true]] as const) {
    await s.mode(mode);
    await (counts ? s.covered : s.refused)(ctx, mode);
    assert.equal(await listed(), counts ? 1 : undefined, mode);
    assert.equal(await approvedActionsNote(s.f.orgId, id) !== "", counts, mode);
    assert.equal((await s.held(id)).length, 1, mode);
  }
});

test("the task page says what a run does with an approved step in each approval mode", async t => {
  const s = await setup(t);
  const gmail = await s.account("team@example.test", "team"), sheets = await s.account("Sales", "team", undefined, "googlesheets");
  const { ctx, task } = await s.run([{}, { connectionId: sheets, connectedAccountId: "grant-" + sheets, actionId: append, fixed: orders.fixed, variable: orders.variable }], gmail, "org");
  const actor = { organizationId: s.f.orgId, userId: s.f.userId, role: "admin" };
  const states = async () => (await listTaskApprovals(actor, task.id, "en"))!.sort((a, b) => a.title.localeCompare(b.title)).map(row => row.state);
  for (const [mode, expected] of [
    ["standard", ["approved", "automatic"]], ["autonomous", ["approved", "automatic"]], ["strict", ["approved", "approved"]], ["manual", ["manual", "manual"]],
  ] as const) {
    await s.mode(mode);
    assert.deepEqual(await states(), expected, mode);
    for (const [index, input] of [call, addOrders].entries()) await (expected[index] === "manual" ? s.refused : s.covered)(ctx, mode, input);
  }
  await db.update(tables.connection).set({ connectedAccountId: "again" }).where(eq(tables.connection.id, gmail));
  assert.deepEqual(await states(), ["ended", "manual"], "a reconnected account needs a new approval in every mode");
});
