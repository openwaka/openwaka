import { createReminder, db, ensureChat, pollDueReminders, requireRow, tables, webThreadId } from "@waka/db";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { DynamicContext, ToolContext } from "eve/tools";

import { FOLLOW_UP_LIMIT_MESSAGE, reminderTools, scheduledRunTools } from "../tools/reminders";
import { reasonCopy } from "./connector-approval-copy";
import { scriptedDecisions } from "./decision-fixture";
import { approvalCard } from "./approval-fixture";
import { inEve } from "./scheduled-run-fixture";
import { dispatchDueReminders } from "./scheduled-run";
import { slackWorkspace } from "./slack-room-fixture";
import { teamsWorkspace } from "./teams-room-fixture";
import { memberAuth } from "./whatsapp-auth";

// Waka saves a task that stays in the chat it was asked in without a card: a recurring one always, a one-off within
// 7 days while the member has fewer than 5 active one-off tasks. A scheduled run of a personal one-off task can move it
// later or cancel it.
const orgId = randomUUID();
const users: string[] = [];
const DAY = 86_400_000;

before(async () => {
  await db.insert(tables.organization).values({ id: orgId, name: "Follow-up test", slug: orgId });
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
  for (const id of users) await db.delete(tables.user).where(eq(tables.user.id, id));
  await db.$client.end();
});

/** A fresh web member, so each test counts only its own tasks. */
async function member(timeZone = "UTC") {
  const userId = randomUUID();
  const memberId = randomUUID();
  users.push(userId);
  await db.insert(tables.user).values({ id: userId, name: "Follow-up member", email: `${userId}@example.test`, locale: "en", timeZone });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  const threadId = webThreadId(memberId);
  const chatId = (await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" })).id;
  const auth = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: threadId });
  const session = { auth: { current: auth } };
  return { userId, chatId, session, toolCtx: { session } as unknown as ToolContext };
}

type Member = Awaited<ReturnType<typeof member>>;

function context(session: unknown, now = new Date()) {
  return { session, now, memo: async (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext;
}

async function chatTools(who: Member, now = new Date()) {
  const tools = await reminderTools(context(who.session, now));
  assert.ok(tools);
  const approval = tools.schedule_task.approval;
  assert.ok(approval && "request" in approval && typeof approval.request === "function");
  const request = (toolInput: unknown) => approval.request({ toolInput, session: who.session } as never);
  return { tools, request };
}

/** "YYYY-MM-DD HH:MM" in UTC, the member's time zone. */
function wall(at: Date) {
  return at.toISOString().slice(0, 16).replace("T", " ");
}

const minute = (ms: number) => new Date(Math.floor(ms / 60_000) * 60_000);
const once = (at: Date, title = "Check CI") => ({ kind: "once" as const, at: wall(at), title, instruction: "Check whether CI finished and report the result." });
const approved = (who: Member) => ({ ...who.toolCtx, approval: { responder: { type: "user", id: who.userId } } }) as unknown as ToolContext;

async function save(tools: Awaited<ReturnType<typeof chatTools>>["tools"], input: unknown, ctx: ToolContext) {
  return await tools.schedule_task.execute(input as never, ctx) as unknown as { ok: boolean; error?: string };
}

async function existingOnce(who: Member, count: number, status: "active" | "paused" = "active") {
  for (let index = 0; index < count; index += 1) {
    const row = await createReminder({
      organizationId: orgId, createdByUserId: who.userId, chatId: who.chatId, visibility: "personal", title: `Manual ${index}`,
      instruction: "Created in the console.", timeZone: "UTC", schedule: { kind: "once", at: wall(minute(Date.now() + DAY + index * 60_000)) },
    });
    if (status === "paused") await db.update(tables.reminder).set({ status }).where(eq(tables.reminder.id, row.id));
  }
}

function activeOnce(who: Member) {
  return db.$count(tables.reminder, and(
    eq(tables.reminder.createdByUserId, who.userId), eq(tables.reminder.kind, "once"), eq(tables.reminder.status, "active"),
  ));
}

test("a personal once task for this chat within 7 days saves without approval; a minute past 7 days asks", async () => {
  const who = await member();
  const now = new Date();
  const { request } = await chatTools(who, now);
  const base = minute(now.getTime());
  assert.equal(await request(once(new Date(base.getTime() + 7 * DAY - 60_000))), "not-applicable");
  assert.equal(await request(once(new Date(base.getTime() + 7 * DAY + 2 * 60_000))), "user-approval");
});

const recurring = [
  { kind: "weekly" as const, time: "09:00", weekdays: [1], title: "Weekly", instruction: "Report." },
  { kind: "monthly" as const, time: "09:00", dayOfMonth: 1, title: "Monthly", instruction: "Report." },
  { kind: "interval" as const, everyMinutes: 60, title: "Hourly", instruction: "Check." },
];

test("a later one-off runs only on request and the sixth always waits for a person", async t => {
  const who = await member();
  // The decision includes the current minute. Keep it the same from request to execution.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { tools } = await chatTools(who);
  t.mock.property(process, "env", { ...process.env });
  const { model, say, states, logs } = scriptedDecisions(t, who.userId);
  const ctx = { session: { ...who.session, id: randomUUID(), turn: { id: "turn" } }, abortSignal: new AbortController().signal };
  const input = once(minute(Date.now() + 8 * DAY));
  const propose = (extra = {}) => approvalCard(tools.schedule_task, { ...input, ...extra }, ctx);
  say("Check CI in eight days");
  const allowed = propose();
  assert.equal(await allowed.request(), "approved");
  assert.match(states[0], /Action: schedule_task[^]*one-off[^]*Reaches: this chat[^]*Check CI/);
  assert.equal((await allowed.unapproved()).ok, true);
  assert.equal(states.length, 1, "execution reuses the decision");
  model.asked = 0.2;
  const declined = propose();
  assert.equal(await declined.request(), "user-approval");
  assert.ok(declined.prompt().endsWith(reasonCopy.unrequested.en));
  await assert.rejects(declined.unapproved, /approval/);
  assert.equal(await activeOnce(who), 1);
  model.asked = 1;
  for (const extra of [{ aisaBudgetUsd: 0 }, { aisaBudgetUsd: 1 }, { visibility: "org" }]) {
    assert.equal(await propose(extra).request(), "user-approval");
  }
  await existingOnce(who, 4);
  assert.equal(await propose().request(), "user-approval");
  assert.equal(logs.length, 2);
});

test("in a direct chat personal recurring tasks save without approval; team tasks, a data budget and actions ask", async () => {
  const who = await member();
  const { tools, request } = await chatTools(who);
  const soon = once(minute(Date.now() + 60 * 60_000));
  for (const input of recurring) {
    assert.equal(await request(input), "not-applicable", input.kind);
    assert.equal((await save(tools, input, who.toolCtx)).ok, true, input.kind);
  }
  const saved = () => db.$count(tables.reminder, eq(tables.reminder.createdByUserId, who.userId));
  assert.equal(await saved(), 3);
  for (const input of [...recurring, soon]) for (const extra of [{ visibility: "org" }, { aisaBudgetUsd: 0 }, { aisaBudgetUsd: 1 }]) {
    assert.equal(await request({ ...input, ...extra }), "user-approval", input.kind + JSON.stringify(extra));
    await assert.rejects(save(tools, { ...input, ...extra }, who.toolCtx), /requires the user's approval/);
  }
  const actions = [{ tool: "googlesheets.append_row", fixed: {} }];
  assert.notEqual(await request({ ...recurring[0], actions }), "not-applicable");
  await assert.rejects(save(tools, { ...recurring[0], actions }, who.toolCtx), /requires the user's approval/);
  assert.equal(await saved(), 3);
  const invalid = await request({ ...soon, visibility: "org", contextMode: "conversation" });
  assert.equal(typeof invalid === "object" && invalid.type, "denied");
});

test("creating and editing a task distinguish asking on a run from skipping a step", async () => {
  const { tools } = await chatTools(await member());
  for (const tool of [tools.schedule_task, tools.update_scheduled_task]) {
    const schema = z.toJSONSchema(tool.inputSchema as z.ZodType) as { properties: Record<string, { description?: string }> };
    const guidance = schema.properties.actions.description ?? "";
    assert.doesNotMatch(guidance, /unlisted steps that need approval are skipped/i);
    assert.match(guidance, /leave it out of actions.*keep .*in the instruction/i);
    assert.match(guidance, /creator's private chat.*integration_execute.*askFirst.*approval card/i);
    assert.match(guidance, /channels, groups and iMessage.*skip/i);
    assert.match(guidance, /never list forwarding, deleting or paying/i);
    assert.match(guidance, /batches.*custom APIs.*MCP.*ad.*social/i);
  }
});

test("schedule_task states its length limits up front and names the field that is too long", async () => {
  const { tools, request } = await chatTools(await member());
  const schema = z.toJSONSchema(tools.schedule_task.inputSchema as z.ZodType) as { properties: Record<string, { description?: string }> };
  assert.match(schema.properties.title.description ?? "", /60 characters/);
  assert.match(schema.properties.instruction.description ?? "", /2000 characters/);
  const at = minute(Date.now() + DAY);
  assert.deepEqual(await request({ ...once(at), instruction: "x".repeat(2001) }),
    { type: "denied", reason: "Provide an instruction up to 2000 characters (this one has 2001)." });
  assert.deepEqual(await request(once(at, "x".repeat(61))),
    { type: "denied", reason: "Provide a title up to 60 characters (this one has 61)." });
});

for (const late of [true, false]) test(`Monday in New York, approval ${late ? "after" : "before"} the slot`, async t => {
  const who = await member("America/New_York");
  const shown = new Date("2027-03-08T14:00:00Z");
  const due = late ? new Date("2027-03-15T13:00:00Z") : shown;
  // Eve rebuilds dynamic tools on approval, preserving only memoized values.
  const values = new Map<string, unknown>();
  const rebuild = (now: Date) => reminderTools({
    session: who.session, now,
    async memo(key: unknown, run: () => unknown) {
      const id = JSON.stringify(key);
      if (!values.has(id)) values.set(id, await run());
      return values.get(id);
    },
  } as unknown as DynamicContext);
  const tools = await rebuild(new Date(shown.getTime() - 600_000));
  // The data budget brings the card.
  const input = { ...recurring[0], aisaBudgetUsd: 1 };
  const approval = tools?.schedule_task.approval;
  assert.ok(approval && "request" in approval && typeof approval.request === "function" && approval.prompt);
  assert.equal(await approval.request({ toolInput: input, session: who.session } as never), "user-approval");
  const card = String(await approval.prompt({ input } as never));
  assert.match(card, /03\/08\/2027.*09:00.*America\/New_York/);
  t.mock.timers.enable({ apis: ["Date"], now: shown.getTime() + (late ? 300_000 : -300_000) });
  const resumed = await rebuild(new Date());
  assert.ok(resumed);
  const result = await resumed.schedule_task.execute(input, approved(who)) as { task: { id: string; nextRunAt: string }; note?: string };
  const row = await db.query.reminder.findFirst({ where: { id: result.task.id } }).then(requireRow);
  assert.equal(row.nextRunAt?.toISOString(), due.toISOString());
  if (late) assert.match(result.note ?? "", /moved.*2027-03-15T09:00.*America\/New_York/);
  else assert.equal(result.note, undefined);
  assert.match(card, /Destination: .*Web.*Setall/);
  const sent: string[] = [];
  const dispatch = (now: Date) => dispatchDueReminders(async job => { sent.push(job.target.chatRowId); }, now, { reminderIds: [row.id] });
  await dispatch(new Date(due.getTime() - 1));
  assert.deepEqual(sent, []);
  await dispatch(due);
  assert.deepEqual(sent, [who.chatId]);
});

test("schedule_task approval prompt includes readable recurrence summary before approval", async () => {
  const who = await member();
  const { tools } = await chatTools(who);
  const approval = tools.schedule_task.approval;
  assert.ok(approval && typeof approval === "object" && "prompt" in approval && approval.prompt);

  const zhInterval = String(await approval.prompt({
    input: { kind: "interval", everyMinutes: 60, title: "整点巡检", instruction: "每小时检查一次服务状态。" },
  } as never));
  assert.match(zhInterval, /安排「整点巡检」吗？/);
  // No clock time: it would move while the card waits, and a typed yes only counts for an unchanged card.
  assert.match(zhInterval, /每 1 小时 · 首次：批准后 1 小时 \(UTC\)\n发送位置：Setall 网页私聊/);
  assert.doesNotMatch(zhInterval, /接着原对话运行|每次独立运行|WhatsApp ·|Slack ·|Telegram ·|Web chat ·/);

  const zhSeparate = String(await approval.prompt({
    input: { kind: "interval", everyMinutes: 60, title: "独立巡检", instruction: "每小时独立检查一次服务状态。", contextMode: "task" },
  } as never));
  assert.match(zhSeparate, /安排「独立巡检」吗？/);
  assert.doesNotMatch(zhSeparate, /接着原对话运行|每次独立运行|WhatsApp ·|Slack ·|Telegram ·|Web chat ·/);

  const enInterval = String(await approval.prompt({
    input: { kind: "interval", everyMinutes: 45, title: "Service check", instruction: "Check service health every 45 minutes." },
  } as never));
  assert.match(enInterval, /Schedule Service check\?/);
  assert.match(enInterval, /Every 45 min · First run: 45 min after approval \(UTC\)\nDestination: Private Web chat with Setall/);
  assert.doesNotMatch(enInterval, /Runs in this chat|Runs separately each time|WhatsApp ·|Slack ·|Telegram ·|Web chat ·/);

  const ptInterval = String(await approval.prompt({
    input: { kind: "interval", everyMinutes: 60, title: "Verificação horária", instruction: "Verificar o status do serviço a cada hora." },
  } as never));
  assert.match(ptInterval, /Destino: Conversa privada com o Setall no Chat na web/);
  assert.match(ptInterval, /Agendar “Verificação horária”\?/);
  assert.match(ptInterval, /A cada 1h · Primeira execução:/);
  assert.doesNotMatch(ptInterval, /Executa nesta conversa|Executa separadamente|WhatsApp ·|Slack ·|Telegram ·|Web chat ·/);

  const zhOnce = String(await approval.prompt({
    input: { ...once(minute(Date.now() + 2 * 60 * 60_000)), title: "会议提醒", instruction: "提醒我开会。" },
  } as never));
  assert.match(zhOnce, /单次 · /);
  assert.doesNotMatch(zhOnce, /接着原对话运行|每次独立运行|WhatsApp ·|Slack ·|Telegram ·|Web chat ·/);
});

test("the confirmation for an unapproved follow-up includes local time and private destination", async () => {
  const who = await member("Asia/Tokyo");
  const { tools, request } = await chatTools(who);
  const input = once(new Date(Date.now() + DAY));
  assert.equal(await request(input), "not-applicable");
  const saved = await tools.schedule_task.execute(input, who.toolCtx);
  assert.ok("task" in saved);
  assert.ok(saved.task.nextRunAt?.startsWith(input.at.replace(" ", "T")));
  assert.match(saved.task.nextRunAt ?? "", /Asia\/Tokyo/);
  assert.equal(saved.task.destination, "Private Web chat with Setall");
});

test("a task created in chat reports who created it and where, never its text", async (t) => {
  const who = await member();
  const { tools } = await chatTools(who);
  const events = captureProductEvents(t);
  assert.equal((await save(tools, once(minute(Date.now() + 2 * 60 * 60_000), "Private title"), approved(who))).ok, true);
  const sent = await events.next();
  assert.deepEqual([sent.event, sent.distinct_id], ["waka_scheduled_task_created", who.userId]);
  assert.deepEqual(ownProperties(sent), { source: "agent", product: "waka", org_id: orgId, channel: "web",
    schedule_kind: "once", frequency_band: "once", visibility: "personal", context_mode: "task", budget_mode: "default", entry_point: "chat", approved_action_count: 0 });
  await events.none();
});

test("the free quota counts every active once task, manual ones included, and is rechecked when saving", async () => {
  const who = await member();
  await existingOnce(who, 4);
  await existingOnce(who, 2, "paused");
  await createReminder({
    organizationId: orgId, createdByUserId: who.userId, chatId: who.chatId, visibility: "personal", title: "Weekly",
    instruction: "Report.", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  const { tools, request } = await chatTools(who);
  const soon = once(minute(Date.now() + 60 * 60_000));
  assert.equal(await request(soon), "not-applicable");
  const fifth = await save(tools, soon, who.toolCtx);
  assert.ok(fifth.ok);
  assert.equal(await activeOnce(who), 5);

  assert.equal(await request({ ...soon, title: "Sixth" }), "user-approval");
  // An unapproved call that slipped past the policy is refused under the lock and saves nothing.
  const refused = await save(tools, { ...soon, title: "Sixth" }, who.toolCtx);
  assert.deepEqual(refused, { ok: false, error: FOLLOW_UP_LIMIT_MESSAGE });
  assert.equal(await activeOnce(who), 5);
  // The approved retry saves, bounded only by the 30-task limit.
  const sixth = await save(tools, { ...soon, title: "Sixth" }, approved(who));
  assert.ok(sixth.ok);
  assert.equal(await activeOnce(who), 6);
});

test("concurrent unapproved calls at 4 active once tasks save exactly one", async () => {
  const who = await member();
  await existingOnce(who, 4);
  const { tools, request } = await chatTools(who);
  const soon = minute(Date.now() + 60 * 60_000);
  assert.equal(await request(once(soon, "A")), "not-applicable");
  assert.equal(await request(once(soon, "B")), "not-applicable");
  const results = await Promise.all([
    save(tools, once(soon, "A"), who.toolCtx),
    save(tools, once(soon, "B"), who.toolCtx),
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.deepEqual(results.find((result) => !result.ok), { ok: false, error: FOLLOW_UP_LIMIT_MESSAGE });
  assert.equal(await activeOnce(who), 5);
  // The next call goes to the approval policy; a denial writes nothing, an approval saves.
  assert.equal(await request(once(soon, "C")), "user-approval");
  assert.equal(await activeOnce(who), 5);
  assert.ok((await save(tools, once(soon, "C"), approved(who))).ok);
  assert.equal(await activeOnce(who), 6);
});

test("recurring tasks saved without approval stop at 30 tasks", async () => {
  const who = await member();
  const { tools, request } = await chatTools(who);
  for (let index = 0; index < 29; index += 1) {
    await createReminder({
      organizationId: orgId, createdByUserId: who.userId, chatId: who.chatId, visibility: "personal", title: `Weekly ${index}`,
      instruction: "Report.", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
    });
  }
  assert.equal(await request(recurring[0]), "not-applicable");
  const results = await Promise.allSettled([save(tools, recurring[0], who.toolCtx), save(tools, recurring[1], who.toolCtx)]);
  assert.deepEqual(results.map(result => result.status).sort(), ["fulfilled", "rejected"]);
  await assert.rejects(save(tools, recurring[2], who.toolCtx), /already have 30 active or paused tasks/);
  assert.equal(await db.$count(tables.reminder, eq(tables.reminder.createdByUserId, who.userId)), 30);
});

/** schedule_task in a shared room, as the approval policy and then the call see it. */
async function roomTool(ctx: { session: unknown }) {
  const tools = await reminderTools(ctx as unknown as DynamicContext);
  assert.ok(tools);
  const approval = tools.schedule_task.approval;
  assert.ok(approval && "request" in approval && typeof approval.request === "function");
  return {
    request: (toolInput: unknown) => inEve(async () => approval.request({ ...ctx, toolInput, callId: "call" } as never)),
    save: (input: unknown) => inEve(() => save(tools, input, ctx as unknown as ToolContext)),
  };
}

const roomTasks = (organizationId: string) => db.query.reminder.findMany({ where: { organizationId }, orderBy: { createdAt: "asc" } });

test("an internal Slack channel saves team tasks for its thread without approval", async t => {
  const f = await slackWorkspace(t);
  const { request, save } = await roomTool(f.makeContext("CPUBLIC"));
  const soon = once(minute(Date.now() + DAY));
  for (const input of [...recurring, soon]) {
    assert.equal(await request(input), "not-applicable", input.kind);
    assert.equal((await save(input)).ok, true, input.kind);
  }
  const rows = await roomTasks(f.orgId);
  assert.deepEqual(rows.map(row => [row.kind, row.visibility, row.createdByUserId]),
    ["weekly", "monthly", "interval", "once"].map(kind => [kind, "org", f.userId]));
  const chat = await db.query.chat.findFirst({ where: { id: rows[0]!.chatId! } }).then(requireRow);
  assert.equal(chat.channelId, "CPUBLIC:123.456");

  // slack-post.test.ts covers the card for another channel.
  await assert.rejects(save({ ...recurring[0], slackChannel: "#partners" }), /new destination approval/);
  const asks: [string, object][] = [
    ["a budget", { ...recurring[0], aisaBudgetUsd: 1 }],
    ["later than 7 days", once(minute(Date.now() + 8 * DAY))],
  ];
  for (const [name, input] of asks) {
    assert.equal(await request(input), "user-approval", name);
    await assert.rejects(save(input), /requires the user's approval/, name);
  }
  // Team one-off tasks count towards the limit of 5 too.
  for (let index = 2; index <= 5; index += 1) assert.equal((await save({ ...soon, title: `Once ${index}` })).ok, true);
  assert.equal(await request({ ...soon, title: "Sixth" }), "user-approval");
  assert.deepEqual(await save({ ...soon, title: "Sixth" }), { ok: false, error: FOLLOW_UP_LIMIT_MESSAGE });
  assert.equal(await request(recurring[0]), "not-applicable");
  assert.equal((await roomTasks(f.orgId)).length, 8);
});

test("a Slack room that is external or unknown, or turns external before saving, saves nothing without approval", async t => {
  const f = await slackWorkspace(t);
  const { request, save } = await roomTool(f.makeContext("CPUBLIC"));
  const inputs = [...recurring, once(minute(Date.now() + DAY))];
  for (const input of inputs) assert.equal(await request(input), "not-applicable", input.kind);
  for (const [name, change] of [["external", { external: true }], ["unknown", { unavailable: true }]] as const) {
    Object.assign(f.room, { external: false, unavailable: false }, change);
    for (const input of inputs) {
      await assert.rejects(save(input), /requires the user's approval|unavailable|did not answer/, `${name} ${input.kind}`);
      assert.notEqual(await request(input), "not-applicable", `${name} ${input.kind}`);
    }
  }
  assert.deepEqual(await roomTasks(f.orgId), []);
});

test("a call made after a colleague's message joined the caller's turn asks", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("CPUBLIC");
  const { request, save } = await roomTool(ctx);
  assert.equal(await request(recurring[0]), "not-applicable");
  const colleague = memberAuth("waka-slack", { orgId: f.orgId, userId: randomUUID(), memberId: randomUUID() }, {});
  Object.assign(ctx.session.auth, { steeredBy: [colleague] });
  assert.equal(await request(recurring[0]), "user-approval");
  await assert.rejects(save(recurring[0]), /requires the user's approval/);
  assert.deepEqual(await roomTasks(f.orgId), []);
});

test("internal Teams channels and group chats save team tasks without approval, a room with a guest does not", async t => {
  const f = await teamsWorkspace(t);
  const inputs = [...recurring, once(minute(Date.now() + DAY))];
  for (const scope of ["channel", "groupChat"] as const) {
    f.state.mode = "ok";
    const before = (await roomTasks(f.orgId)).length;
    const { request, save } = await roomTool(f.context(scope));
    for (const input of inputs) {
      assert.equal(await request(input), "not-applicable", `${scope} ${input.kind}`);
      assert.equal((await save(input)).ok, true, `${scope} ${input.kind}`);
    }
    assert.equal(await request({ ...recurring[0], aisaBudgetUsd: 1 }), "user-approval");
    for (const mode of ["guest", "down"] as const) {
      f.state.mode = mode;
      for (const input of inputs) await assert.rejects(save(input), /requires the user's approval|unavailable|did not answer/, `${scope} ${mode} ${input.kind}`);
      assert.notEqual(await request(recurring[0]), "not-applicable", `${scope} ${mode}`);
    }
    const rows = (await roomTasks(f.orgId)).slice(before);
    assert.deepEqual(rows.map(row => row.visibility), ["org", "org", "org", "org"]);
  }
});

/** Create a task due a minute ago and claim it, as the scheduler does, returning the run's session. */
async function startRun(who: Member, input: { kind?: "once" | "weekly"; visibility?: "personal" | "org" } = {}) {
  const due = minute(Date.now() - 60_000);
  const created = new Date(due.getTime() - 60_000);
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: who.userId, chatId: who.chatId, visibility: input.visibility ?? "personal",
    title: "Follow up on CI", instruction: "Check CI and report.", timeZone: "UTC", now: created,
    schedule: input.kind === "weekly"
      ? { kind: "weekly", minuteOfDay: due.getUTCHours() * 60 + due.getUTCMinutes(), weekdays: [((due.getUTCDay() + 6) % 7) + 1] }
      : { kind: "once", at: wall(due) },
  });
  if (input.kind === "weekly") {
    await db.update(tables.reminder).set({ nextRunAt: due }).where(eq(tables.reminder.id, reminder.id));
  }
  const sends: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async (job) => { sends.push(job); }, undefined, { reminderIds: [reminder.id] });
  const sent = sends[0];
  assert.ok(sent);
  const attributes: Record<string, unknown> = sent.auth.attributes;
  const segmentId = String(attributes.scheduledSegmentId);
  // Settle the run's placeholder so the chat can take the next run.
  await db.update(tables.message).set({ status: "done", finishedAt: new Date() }).where(eq(tables.message.id, segmentId));
  const session = { auth: { current: sent.auth } };
  return {
    reminderId: reminder.id, occurrenceId: String(attributes.scheduledOccurrenceId), session,
    toolCtx: { session } as unknown as ToolContext, createdAt: created,
  };
}

async function runTools(run: Awaited<ReturnType<typeof startRun>>) {
  const tools = await scheduledRunTools(context(run.session));
  assert.ok(tools);
  const typed = tools as unknown as Record<string, { execute: (input: unknown, ctx: ToolContext) => Promise<unknown>; approval?: unknown } | undefined>;
  return typed;
}

const reminderOf = (id: string) => db.query.reminder.findFirst({ where: { id } }).then(requireRow);

test("a scheduled run of a personal once task gets only update and cancel for that task, without approval", async () => {
  const who = await member();
  const run = await startRun(who);
  assert.equal(await reminderTools(context(run.session)), null);
  const tools = await runTools(run);
  assert.deepEqual(Object.keys(tools).sort(), ["cancel_scheduled_task", "update_scheduled_task"]);
  assert.equal(tools.update_scheduled_task?.approval, undefined);
  assert.equal(tools.cancel_scheduled_task?.approval, undefined);

  // Every run lists the same texts, or runs could not share the cached prompt. The tool refuses instead.
  const weekly = await startRun(await member(), { kind: "weekly" });
  const weeklyTools = await runTools(weekly);
  assert.equal(JSON.stringify(weeklyTools), JSON.stringify(tools));
  assert.doesNotMatch(JSON.stringify(weeklyTools), new RegExp(weekly.reminderId));
  await assert.rejects(weeklyTools.update_scheduled_task!.execute({ id: weekly.reminderId, schedule: { kind: "once", at: wall(minute(Date.now() + DAY)) } }, weekly.toolCtx), /only move a one-off task/);
  const team = await startRun(await member(), { visibility: "org" });
  assert.equal(await scheduledRunTools(context(team.session)), null);
});

test("a run moves its own once task later, within 7 days of creation, and the next slot runs again", async () => {
  const who = await member();
  const run = await startRun(who);
  const started = await reminderOf(run.reminderId);
  assert.equal(started.status, "completed");
  assert.equal(started.nextRunAt, null);
  const tools = await runTools(run);
  const update = tools.update_scheduled_task!;
  const later = minute(Date.now() + 2 * 60 * 60_000);

  const other = await createReminder({
    organizationId: orgId, createdByUserId: who.userId, chatId: who.chatId, visibility: "personal", title: "Other",
    instruction: "Other.", timeZone: "UTC", schedule: { kind: "once", at: wall(later) },
  });
  await assert.rejects(update.execute({ id: other.id, schedule: { kind: "once", at: wall(later) } }, run.toolCtx), /only change the task that is running now/);
  await assert.rejects(update.execute({ id: run.reminderId, title: "Renamed", schedule: { kind: "once", at: wall(later) } }, run.toolCtx));
  await assert.rejects(update.execute({ id: run.reminderId, schedule: { kind: "weekly", time: "09:00", weekdays: [1] } }, run.toolCtx), /later one-off time/);
  await assert.rejects(update.execute({ id: run.reminderId, schedule: { kind: "once", at: wall(new Date(run.createdAt.getTime() + 7 * DAY + 60_000)) } }, run.toolCtx), /at most 7 days/);

  const moved = await update.execute({ id: run.reminderId, schedule: { kind: "once", at: wall(later) } }, run.toolCtx);
  assert.ok(moved && typeof moved === "object" && "ok" in moved && moved.ok);
  const reactivated = await reminderOf(run.reminderId);
  assert.equal(reactivated.status, "active");
  assert.equal(reactivated.nextRunAt?.getTime(), later.getTime());
  assert.equal(reactivated.scheduleVersion, started.scheduleVersion + 1);
  const occurrence = await db.query.reminderOccurrence.findFirst({ where: { id: run.occurrenceId } }).then(requireRow);
  assert.equal(occurrence.status, "executed");
  // Moving earlier than the current slot is refused and leaves the task unchanged.
  await assert.rejects(update.execute({ id: run.reminderId, schedule: { kind: "once", at: wall(new Date(later.getTime() - 60 * 60_000)) } }, run.toolCtx), /later than the task's current time/);
  assert.equal((await reminderOf(run.reminderId)).nextRunAt?.getTime(), later.getTime());

  // Nothing is due before the new slot; at the new slot one new occurrence is queued.
  const early = await pollDueReminders({ reminderIds: [run.reminderId], dispatch: () => {} });
  assert.equal(early.outcomes.length, 0);
  const due = await pollDueReminders({ now: new Date(later.getTime() + 1000), reminderIds: [run.reminderId], dispatch: () => {} });
  assert.deepEqual(due.outcomes.map((outcome) => outcome.outcome), ["queued"]);
  const occurrences = await db.query.reminderOccurrence.findMany({ where: { reminderId: run.reminderId }, orderBy: { scheduledAt: "asc" } });
  assert.deepEqual(occurrences.map((row) => row.status), ["executed", "pending"]);
});

test("cancel in a run removes only its own task; a cancelled task is never moved back", async () => {
  const who = await member();
  const run = await startRun(who);
  const tools = await runTools(run);
  const other = await createReminder({
    organizationId: orgId, createdByUserId: who.userId, chatId: who.chatId, visibility: "personal", title: "Other",
    instruction: "Other.", timeZone: "UTC", schedule: { kind: "once", at: wall(minute(Date.now() + DAY)) },
  });
  await assert.rejects(tools.cancel_scheduled_task!.execute({ id: other.id }, run.toolCtx), /only change the task that is running now/);
  assert.equal((await reminderOf(other.id)).status, "active");

  const later = minute(Date.now() + 60 * 60_000);
  await tools.update_scheduled_task!.execute({ id: run.reminderId, schedule: { kind: "once", at: wall(later) } }, run.toolCtx);
  await tools.cancel_scheduled_task!.execute({ id: run.reminderId }, run.toolCtx);
  const cancelled = await reminderOf(run.reminderId);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.nextRunAt, null);
  await assert.rejects(tools.update_scheduled_task!.execute({ id: run.reminderId, schedule: { kind: "once", at: wall(later) } }, run.toolCtx));
  assert.equal((await reminderOf(run.reminderId)).status, "cancelled");
  // The list stays as it was, or the provider would read the whole conversation again. The tools refuse.
  const after = await runTools(run);
  assert.deepEqual(Object.keys(after), Object.keys(tools));
  await assert.rejects(after.cancel_scheduled_task!.execute({ id: run.reminderId }, run.toolCtx), /can no longer be changed/);

  // Cancelling from a chat still asks for approval.
  const { tools: chat } = await chatTools(who);
  const approval = chat.cancel_scheduled_task.approval;
  assert.ok(approval && "request" in approval);
  assert.equal(await approval.request({ toolInput: { id: other.id }, session: who.session } as never), "user-approval");
});

test("a reschedule racing a cancel always ends cancelled with no next run", async () => {
  for (let round = 0; round < 5; round += 1) {
    const who = await member();
    const run = await startRun(who);
    const tools = await runTools(run);
    const later = minute(Date.now() + 60 * 60_000);
    const { tools: chat } = await chatTools(who);
    const [moved, cancelled] = await Promise.allSettled([
      tools.update_scheduled_task!.execute({ id: run.reminderId, schedule: { kind: "once", at: wall(later) } }, run.toolCtx),
      // The person cancels from their chat while the run moves the task.
      chat.cancel_scheduled_task.execute({ id: run.reminderId }, approved(who)),
    ]);
    assert.equal(cancelled.status, "fulfilled");
    if (moved.status === "rejected") {
      // Cancellation can be observed during run verification or after the edit takes the row lock.
      assert.ok(moved.reason instanceof Error);
      assert.match(moved.reason.message, /^(?:This task can no longer be changed from this run|This task was cancelled and cannot be moved)\.$/);
    }
    const final = await reminderOf(run.reminderId);
    assert.equal(final.status, "cancelled");
    assert.equal(final.nextRunAt, null);
    const due = await pollDueReminders({ now: new Date(later.getTime() + 1000), reminderIds: [run.reminderId], dispatch: () => {} });
    assert.equal(due.outcomes.length, 0);
  }
});

test("schedule_task and update_scheduled_task adapt their minimum interval to the deployment cadence", async () => {
  const who = await member();
  const proToken = "e30." + Buffer.from(JSON.stringify({ plan: "pro" })).toString("base64url") + ".test";
  const saved = { VERCEL: process.env.VERCEL, VERCEL_OIDC_TOKEN: process.env.VERCEL_OIDC_TOKEN };
  const restore = () => {
    if (saved.VERCEL === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = saved.VERCEL;
    if (saved.VERCEL_OIDC_TOKEN === undefined) delete process.env.VERCEL_OIDC_TOKEN;
    else process.env.VERCEL_OIDC_TOKEN = saved.VERCEL_OIDC_TOKEN;
  };

  try {
    // Local / minute-cadence: accepts 10 minutes, rejects 9 minutes.
    delete process.env.VERCEL;
    delete process.env.VERCEL_OIDC_TOKEN;
    {
      const { tools } = await chatTools(who);
      assert.match(tools.schedule_task.description ?? "", /everyMinutes \(at least 10\)/);
      const approval = tools.schedule_task.approval;
      assert.ok(approval && "request" in approval);
      const tenReq = await approval.request({
        toolInput: { kind: "interval", everyMinutes: 10, title: "Ten min", instruction: "Check status." },
        session: who.session,
      } as never);
      assert.equal(tenReq, "not-applicable");
      const nineReq = await approval.request({
        toolInput: { kind: "interval", everyMinutes: 9, title: "Nine min", instruction: "Check status." },
        session: who.session,
      } as never);
      assert.equal(typeof nineReq === "object" && nineReq.type, "denied");
      const created = await save(
        tools,
        { kind: "interval", everyMinutes: 10, title: "Ten min", instruction: "Check status." },
        approved(who),
      ) as { ok: boolean; task?: { id: string; schedule?: { kind?: string; everyMinutes?: number } | null } };
      assert.equal(created.ok, true);
      assert.equal(created.task?.schedule?.kind, "interval");
      assert.equal(created.task?.schedule?.everyMinutes, 10);
    }

    // Vercel Hobby (15-minute cadence): advertises 30 minutes and rejects 10 minutes on create and update.
    process.env.VERCEL = "1";
    process.env.VERCEL_OIDC_TOKEN = "";
    {
      const { tools } = await chatTools(who);
      assert.match(tools.schedule_task.description ?? "", /at least 30 on this Vercel Hobby deployment/);
      const approval = tools.schedule_task.approval;
      assert.ok(approval && "request" in approval);
      const tenReq = await approval.request({
        toolInput: { kind: "interval", everyMinutes: 10, title: "Hobby ten", instruction: "Check status." },
        session: who.session,
      } as never);
      assert.equal(typeof tenReq === "object" && tenReq.type, "denied");
      const thirtyReq = await approval.request({
        toolInput: { kind: "interval", everyMinutes: 30, title: "Hobby thirty", instruction: "Check status." },
        session: who.session,
      } as never);
      assert.equal(thirtyReq, "not-applicable");
      const created = await save(
        tools,
        { kind: "interval", everyMinutes: 30, title: "Hobby thirty", instruction: "Check status." },
        approved(who),
      ) as { ok: boolean; task?: { id: string } };
      assert.equal(created.ok, true);
      const updateApproval = tools.update_scheduled_task.approval;
      assert.ok(updateApproval && "request" in updateApproval);
      const shrinkReq = await updateApproval.request({
        toolInput: { id: created.task!.id, schedule: { kind: "interval", everyMinutes: 10 } },
        session: who.session,
      } as never);
      assert.equal(typeof shrinkReq === "object" && shrinkReq.type, "denied");
    }

    // Vercel Pro: back to 10 minutes.
    process.env.VERCEL = "1";
    process.env.VERCEL_OIDC_TOKEN = proToken;
    {
      const { tools } = await chatTools(who);
      assert.match(tools.schedule_task.description ?? "", /everyMinutes \(at least 10\)/);
    }
  } finally {
    restore();
  }
});
