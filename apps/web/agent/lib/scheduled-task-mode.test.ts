import {
  createReminder,
  db,
  ensureChat,
  whatsappThreadId,
  type RunAudience,
  recentRunOutcomes,
  requireRow,
  scheduledTriggerParts,
  tables,
  transaction,
  webThreadId,
} from "@waka/db";
import { assertLockedReminderUpdateAllowed } from "@waka/db/reminder-management";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { DynamicContext, ToolContext } from "eve/tools";

import scheduledHook from "../hooks/scheduled";
import taskMemory from "../memory/task";
import { personalReminderDefault, reminderTools } from "../tools/reminders";
import { memoryGrant } from "./memory-scope";
import { dispatchDueReminders, isIsolatedScheduledAuth, recentRunsText, scheduledSessionAddress } from "./scheduled-run";
import { memberAuth } from "./whatsapp-auth";

// Part 2 of long-term memory: a scheduled task runs either in its chat's conversation or separately each time (task
// mode), with its own task memory and the outcomes of its recent runs.
const orgId = randomUUID();
const userId = randomUUID();
const memberId = randomUUID();
const threadId = webThreadId(memberId);
const auth = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: threadId });
let memoryDir = "";
let chatId = "";

before(async () => {
  memoryDir = await mkdtemp(join(tmpdir(), "waka-task-memory-"));
  process.env.WAKA_LOCAL_BLOB_DIR = memoryDir;
  await db.insert(tables.organization).values({ id: orgId, name: "Task mode test", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Task creator", email: `${userId}@example.test`, emailVerified: true, locale: "en", timeZone: "UTC" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  chatId = (await ensureChat({ platform: "web", channelId: threadId, threadRootId: memberId, organizationId: orgId, chatType: "p2p" })).id;
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
  await db.delete(tables.user).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  await rm(memoryDir, { recursive: true, force: true });
  await db.$client.end();
});

function chatTools() {
  const session = { auth: { current: auth } };
  const ctx = { session, now: new Date(), memo: async (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext;
  return { tools: reminderTools(ctx), toolCtx: { session } as unknown as ToolContext, session };
}

/** Creates a task due a minute ago and dispatches it, returning the run Eve would receive. */
async function dueRun(input: { visibility: "personal" | "org"; contextMode?: "conversation" | "task" | null; instruction?: string }) {
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId, title: "Vendor check", instruction: input.instruction ?? "Check the vendor's release notes.",
    visibility: input.visibility, timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) },
    ...(input.contextMode ? { contextMode: input.contextMode } : {}),
    now: new Date(at.getTime() - 60_000),
  });
  // A task created before the mode existed has no stored mode.
  if (input.contextMode === null) {
    await db.update(tables.reminder).set({ contextMode: null }).where(eq(tables.reminder.id, reminder.id)).returning().then(([row]) => requireRow(row));
  }
  const sends: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async (job) => { sends.push(job); }, undefined, { reminderIds: [reminder.id] });
  const sent = sends.find((job) => job.target.chatRowId === chatId);
  assert.ok(sent);
  const attributes: Record<string, unknown> = sent.auth.attributes;
  // Finish the run so the next one can claim the chat.
  await db.update(tables.message).set({ status: "done", finishedAt: new Date() })
    .where(eq(tables.message.id, String(attributes.scheduledSegmentId))).returning().then(([row]) => requireRow(row));
  return { sent, reminderId: reminder.id, occurrenceId: String(attributes.scheduledOccurrenceId), current: { current: sent.auth } };
}

const signal = () => new AbortController().signal;

test("only channels with follow-up support default new personal reminders to separate runs", () => {
  for (const channel of ["web", "slack", "whatsapp", "telegram"] as const) assert.equal(personalReminderDefault(channel), "task");
  for (const channel of ["teams", "imessage"] as const) assert.equal(personalReminderDefault(channel), "conversation");
});

test("chat tools create, list and switch the context mode; a team task only runs separately", async () => {
  const { tools: pending, toolCtx, session } = chatTools();
  const tools = await pending;
  assert.ok(tools);
  const approval = tools.schedule_task.approval;
  assert.ok(approval && "prompt" in approval && typeof approval.prompt === "function" && typeof approval.request === "function");
  const proposal = { kind: "weekly" as const, time: "09:00", weekdays: [1], title: "Weekly report", instruction: "Pull the numbers and report." };
  const taskModePrompt = approval.prompt({ callId: "a", toolName: "schedule_task", input: proposal });
  const chatModePrompt = approval.prompt({ callId: "b", toolName: "schedule_task", input: { ...proposal, contextMode: "conversation" } });
  for (const prompt of [taskModePrompt, chatModePrompt]) {
    assert.match(prompt, /^Schedule “Weekly report”\?\n/);
    assert.match(prompt, /Pull the numbers and report\.$/);
    assert.doesNotMatch(prompt, /Runs separately each time|Runs in this chat|Web chat ·|Slack ·|Telegram ·|WhatsApp ·/);
  }
  const denied = await approval.request({ toolInput: { ...proposal, visibility: "org", contextMode: "conversation" }, session } as never);
  assert.equal(typeof denied === "object" && denied.type, "denied");

  const approvedCtx = { ...toolCtx, approval: { responder: { type: "user", id: userId } } } as unknown as ToolContext;
  const separate = await tools.schedule_task.execute(proposal, approvedCtx);
  const inChat = await tools.schedule_task.execute({ ...proposal, title: "Ping me", contextMode: "conversation" }, approvedCtx);
  const team = await tools.schedule_task.execute({ ...proposal, title: "Team digest", visibility: "org" }, approvedCtx);
  assert.ok("task" in separate && "task" in inChat && "task" in team);
  assert.equal(separate.task.contextMode, "task");
  assert.equal(inChat.task.contextMode, "conversation");
  assert.equal(team.task.contextMode, "task");
  await assert.rejects(async () => tools.schedule_task.execute({ ...proposal, visibility: "org", contextMode: "conversation" }, approvedCtx), /team task/);

  const listed = await tools.list_scheduled_tasks.execute({}, toolCtx);
  assert.ok("tasks" in listed);
  assert.deepEqual(Object.fromEntries(listed.tasks.map((task) => [task.title, task.contextMode])),
    { "Weekly report": "task", "Ping me": "conversation", "Team digest": "task" });

  const switched = await tools.update_scheduled_task.execute({ id: inChat.task.id, contextMode: "task" }, toolCtx);
  assert.ok("task" in switched);
  assert.equal(switched.task.contextMode, "task");
  await tools.update_scheduled_task.execute({ id: inChat.task.id, contextMode: "conversation" }, toolCtx);
  const promoted = await tools.update_scheduled_task.execute({ id: inChat.task.id, visibility: "org" }, approvedCtx);
  assert.ok("task" in promoted);
  assert.equal(promoted.task.contextMode, "task");
  assert.match(String("note" in promoted && promoted.note), /contextMode is now task/);
  await assert.rejects(async () => tools.update_scheduled_task.execute({ id: team.task.id, contextMode: "conversation" }, toolCtx), /always runs separately/);
  // Back to personal requires explicit instruction + approval, and keeps running separately until changed.
  const demoted = await tools.update_scheduled_task.execute({ id: inChat.task.id, visibility: "personal", instruction: proposal.instruction }, approvedCtx);
  assert.ok("task" in demoted);
  assert.equal(demoted.task.contextMode, "task");

  for (const task of [separate.task, inChat.task, team.task]) await tools.cancel_scheduled_task.execute({ id: task.id }, toolCtx);
});

test("a new personal one-off runs without chat history unless the person asks for it", async () => {
  const { tools: pending, toolCtx } = chatTools();
  const tools = await pending;
  assert.ok(tools);
  const at = new Date(Date.now() + 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  const input = { kind: "once" as const, at, title: "Follow up", instruction: "Check whether Pat has replied to thread T-7 in account Work. Remind me only if unanswered." };
  const approved = { ...toolCtx, approval: { responder: { type: "user", id: userId } } } as unknown as ToolContext;
  const check = async (mode?: "task" | "conversation") => {
    const result = await tools.schedule_task.execute({ ...input, contextMode: mode }, approved);
    assert.ok("task" in result);
    assert.equal(result.task.contextMode, mode ?? "task");
    const saved = await db.query.reminder.findFirst({ where: { id: result.task.id } });
    assert.equal(saved?.contextMode, mode ?? "task");
    assert.equal(saved?.instruction, input.instruction);
    await tools.cancel_scheduled_task.execute({ id: result.task.id }, toolCtx);
  };
  await check();
  await check("task");
  await check("conversation");
});

test("permanent cancellation checks the id before asking and names the task in the prompt", async () => {
  const { tools: pending, toolCtx, session } = chatTools();
  const tools = await pending;
  assert.ok(tools);
  const approval = tools.cancel_scheduled_task.approval;
  assert.ok(approval && "request" in approval && typeof approval.prompt === "function");
  const missing = await approval.request({ toolInput: { id: "no-such-task" }, session } as never);
  assert.deepEqual(missing, { type: "denied", reason: "Scheduled task was not found in this workspace." });

  const approvedCtx = { ...toolCtx, approval: { responder: { type: "user", id: userId } } } as unknown as ToolContext;
  const created = await tools.schedule_task.execute({ title: "Inventory", instruction: "Check stock.", kind: "weekly", time: "09:00", weekdays: [2] }, approvedCtx);
  assert.ok("task" in created);
  assert.equal(await approval.request({ toolInput: { id: created.task.id }, session } as never), "user-approval");
  assert.match(approval.prompt({ callId: "c", toolName: "cancel_scheduled_task", input: { id: created.task.id } }), /^Permanently cancel Inventory\?\n/);
  // Pausing is an update, and the task stays listed.
  await tools.update_scheduled_task.execute({ id: created.task.id, status: "paused" }, toolCtx);
  const listed = await tools.list_scheduled_tasks.execute({}, toolCtx);
  assert.ok("tasks" in listed);
  assert.equal(listed.tasks.find((task) => task.id === created.task.id)?.status, "paused");
  await tools.cancel_scheduled_task.execute({ id: created.task.id }, toolCtx);
});

test("an existing personal task continues its conversation; a task-mode run gets a fresh session that settles closed", async () => {
  const legacy = await dueRun({ visibility: "personal", contextMode: null });
  assert.equal((legacy.sent.auth.attributes as Record<string, unknown>).scheduledContextMode, "conversation");
  assert.equal(isIsolatedScheduledAuth(legacy.sent.auth), false);
  assert.equal(scheduledSessionAddress("web", threadId, legacy.sent.auth), threadId);
  assert.match(legacy.sent.text, /original Web chat conversation/);
  assert.doesNotMatch(legacy.sent.text, /Recent runs/);

  const separate = await dueRun({ visibility: "personal", contextMode: "task" });
  assert.equal(isIsolatedScheduledAuth(separate.sent.auth), true);
  assert.equal(scheduledSessionAddress("web", threadId, separate.sent.auth), JSON.stringify([threadId, separate.occurrenceId]));
  assert.match(separate.sent.text, /new session without earlier chat history/);
  // Recent outcomes come with task memory, once the run's audience is known, not in the trigger.
  assert.match(separate.sent.text, /recent run outcomes \(recalled with task memory\)/);
  assert.doesNotMatch(separate.sent.text, /Recent runs of this task/);
  assert.doesNotMatch(separate.sent.text, /original Web chat conversation/);

  // Every platform isolates a personal task-mode run by occurrence, like a team run.
  for (const platform of ["whatsapp", "slack", "telegram"] as const) {
    assert.equal(scheduledSessionAddress(platform, "addr", separate.sent.auth), JSON.stringify(["addr", separate.occurrenceId]));
  }

  const ended: string[] = [];
  const ctx = (current: unknown) => ({ session: { auth: { initiator: current, current } }, end: (reason?: string) => ended.push(reason ?? ""), cancel: () => {} }) as never;
  const settled = scheduledHook.events["turn.settled"]!;
  await settled({ data: { outcome: "completed" } } as never, ctx(legacy.sent.auth));
  assert.deepEqual(ended, []);
  await settled({ data: { outcome: "completed" } } as never, ctx(separate.sent.auth));
  assert.deepEqual(ended, ["Scheduled run settled."]);

  const team = await dueRun({ visibility: "org" });
  assert.equal((team.sent.auth.attributes as Record<string, unknown>).scheduledContextMode, "task");
  assert.equal(scheduledSessionAddress("web", threadId, team.sent.auth), JSON.stringify([threadId, team.occurrenceId]));
});

test("a dispatched run signs the model level of its saved instruction and leaves the instruction as written", async () => {
  for (const mode of [{ visibility: "personal", contextMode: "conversation" }, { visibility: "personal", contextMode: "task" }, { visibility: "org" }] as const) {
    for (const [instruction, level] of [
      ["!deep Compare the suppliers.", "deep"], ["Compare the suppliers. !fast", "fast"], ["Compare the suppliers.", undefined],
      ["> !deep\nTranslate the line above.", undefined], ["Explain `!deep`.", undefined], ["!fast or !deep", undefined],
    ] as const) {
      const { sent } = await dueRun({ ...mode, instruction });
      assert.equal((sent.auth.attributes as Record<string, unknown>).scheduledModelCommand, level, instruction);
      assert.ok(sent.text.endsWith("Instruction: " + instruction));
    }
  }
});

test("recent runs list the last three finished runs only, without the current, running, unknown or unstarted ones", async () => {
  // Its own chat: the history below holds a running segment, which would hold the main chat's lock.
  const historyChat = (await ensureChat({ platform: "web", channelId: `history-${randomUUID()}`, threadRootId: memberId, organizationId: orgId, chatType: "p2p" })).id;
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: historyChat, title: "History", instruction: "x", visibility: "personal", contextMode: "task",
    timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  const audience = { visibility: "personal" as const, platform: "web", audience: "direct", chatId: historyChat };
  const base = Date.UTC(2026, 10, 2, 9);
  let slot = 0;
  async function occurrence(status: string, segment?: { status: string; error?: string }) {
    const at = new Date(base + slot++ * 86_400_000);
    const turnId = segment ? randomUUID() : null;
    if (turnId && segment) {
      const [trigger] = scheduledTriggerParts({ reminderId: reminder.id, title: "History", instruction: "x", scheduledAt: at, timeZone: "UTC" });
      const parts = [{ ...trigger, data: { ...(trigger as { data: object }).data, audience } }];
      await db.insert(tables.message).values([
        { id: turnId, organizationId: orgId, chatId: historyChat, role: "user", parts, turnId },
        { id: randomUUID(), organizationId: orgId, chatId: historyChat, role: "assistant", parts: [], turnId, status: segment.status, error: segment.error ?? null },
      ]);
    }
    const [row] = await db.insert(tables.reminderOccurrence).values({
      reminderId: reminder.id, scheduledAt: at, status, messageId: turnId, executedAt: turnId ? at : null, error: status === "failed" ? "whatsapp_not_linked" : null,
    }).returning();
    return requireRow(row).id;
  }
  await occurrence("executed", { status: "done" }); // oldest success, beyond the limit
  await occurrence("executed", { status: "failed", error: "web_send_failed" });
  await occurrence("missed");
  await occurrence("executed", { status: "done" });
  await occurrence("skipped");
  await occurrence("failed"); // failed before starting a turn
  await occurrence("executed", { status: "failed", error: "credits_exhausted   with detail" });
  await occurrence("executed", { status: "unknown" }); // interrupted
  await occurrence("executed", { status: "running" });
  const current = await occurrence("executed", { status: "unknown" }); // this run, just claimed

  const runs = await recentRunOutcomes(reminder.id, current, audience);
  assert.deepEqual(runs.map((run) => [run.runAt.toISOString().slice(0, 10), run.outcome, run.reason]), [
    ["2026-11-08", "failed", "credits_exhausted   with detail"],
    ["2026-11-05", "succeeded", null],
    ["2026-11-03", "failed", "web_send_failed"],
  ]);
  const text = recentRunsText(runs, "UTC");
  assert.match(text, /^Recent runs of this task, newest first \(this run excluded\):\n- .+: failed \(credits_exhausted with detail\)\n- .+: succeeded\n- .+: failed \(web_send_failed\)$/);
  assert.doesNotMatch(text, /Check|instruction/);
});

test("task memory belongs to one task-mode run's task, audience and destination; writes stop when the task is cancelled", async () => {
  const conversation = await dueRun({ visibility: "personal", contextMode: "conversation" });
  assert.equal(await memoryGrant("task", conversation.current, signal()), undefined);

  const run = await dueRun({ visibility: "personal", contextMode: "task" });
  const scope = [orgId, run.reminderId, "personal", "web", "direct", chatId];
  assert.deepEqual(await memoryGrant("task", run.current, signal()), { scope, writable: true });
  assert.deepEqual(await memoryGrant("personal", run.current, signal()), { scope: [orgId, memberId], writable: false });
  assert.deepEqual(await memoryGrant("organization", run.current, signal()), { scope: [orgId], writable: false });
  assert.equal(await memoryGrant("channel", run.current, signal()), undefined);

  // The run's own save tool writes task memory, also while the task is paused, and stops once it is cancelled.
  const abortSignal = signal();
  const tools = await taskMemory.provider.tools!({
    session: { id: "task-session", auth: { current: run.sent.auth, initiator: run.sent.auth } },
    channel: { kind: "channel:web", metadata: {} }, abortSignal,
    memory: { slot: "task", scope: { key: randomUUID(), namespace: "test", value: scope } },
  } as never);
  assert.ok(tools);
  const save = async (text: string) => tools.save_memory.execute({ text }, { abortSignal } as ToolContext);
  await save("Vendor moved its release day to Wednesday.");
  await db.update(tables.reminder).set({ status: "paused" }).where(eq(tables.reminder.id, run.reminderId)).returning().then(([row]) => requireRow(row));
  assert.deepEqual(await memoryGrant("task", run.current, signal(), true), { scope, writable: true });
  await save("Release notes live on the changelog page.");
  // Cancelling keeps the claimed run's reads but refuses new writes.
  await db.update(tables.reminder).set({ status: "cancelled" }).where(eq(tables.reminder.id, run.reminderId)).returning().then(([row]) => requireRow(row));
  assert.deepEqual(await memoryGrant("task", run.current, signal(), true), { scope, writable: false });
  await assert.rejects(async () => save("A new fact after cancelling."), /permission.*expired/);
  // A run whose task changed mode or visibility after it started gets no task memory.
  await db.update(tables.reminder).set({ status: "active", contextMode: "conversation" }).where(eq(tables.reminder.id, run.reminderId)).returning().then(([row]) => requireRow(row));
  assert.equal(await memoryGrant("task", run.current, signal(), true), undefined);
  await db.update(tables.reminder).set({ contextMode: "task", visibility: "org" }).where(eq(tables.reminder.id, run.reminderId)).returning().then(([row]) => requireRow(row));
  assert.equal(await memoryGrant("task", run.current, signal(), true), undefined);
  // Another occurrence id (a forged or stale attribute) gets nothing.
  const forged = { current: { ...run.sent.auth, attributes: { ...run.sent.auth.attributes, scheduledOccurrenceId: conversation.occurrenceId } } };
  assert.equal(await memoryGrant("task", forged, signal(), true), undefined);

  // A team task: its own task memory, team memory read-only, never the creator's personal memory.
  const team = await dueRun({ visibility: "org" });
  assert.deepEqual(await memoryGrant("task", team.current, signal()), { scope: [orgId, team.reminderId, "org", "web", "direct", chatId], writable: true });
  assert.deepEqual(await memoryGrant("organization", team.current, signal()), { scope: [orgId], writable: false });
  assert.equal(await memoryGrant("personal", team.current, signal()), undefined);

  // Interactive chats never see task memory.
  assert.equal(await memoryGrant("task", { current: auth }, signal()), undefined);
});

/**
 * A finished run as startScheduledTurn and the task recall leave it: a trigger written to the run's chat, optionally
 * carrying its recorded audience, and a finished segment.
 */
async function finishedRun(reminderId: string, runChatId: string, at: Date, audience?: RunAudience, segmentStatus = "done") {
  const turnId = randomUUID();
  const [trigger] = scheduledTriggerParts({ reminderId, title: "x", instruction: "x", scheduledAt: at, timeZone: "UTC" });
  const parts = audience ? [{ ...trigger, data: { ...(trigger as { data: object }).data, audience } }] : [trigger];
  await db.insert(tables.message).values([
    { id: turnId, organizationId: orgId, chatId: runChatId, role: "user", parts, turnId },
    { id: randomUUID(), organizationId: orgId, chatId: runChatId, role: "assistant", parts: [], turnId, status: segmentStatus, error: segmentStatus === "failed" ? "x_send_failed" : null },
  ]);
  const [row] = await db.insert(tables.reminderOccurrence).values({ reminderId, scheduledAt: at, status: "executed", messageId: turnId, executedAt: at }).returning();
  return requireRow(row).id;
}

test("recent runs match the recorded audience exactly and take the latest three after matching", async () => {
  const chat = async (platform: "web" | "whatsapp" | "slack", channelId: string, chatType: "p2p" | "group" = "p2p") =>
    (await ensureChat({ platform, channelId, threadRootId: memberId, organizationId: orgId, chatType })).id;
  const shared = await chat("web", `audience-${randomUUID()}`);
  const elsewhere = await chat("whatsapp", `whatsapp:audience:${randomUUID()}`);
  const room = await chat("slack", `C${randomUUID().slice(0, 8).toUpperCase()}:1796000001.000001`, "group");
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId: shared, title: "Audience", instruction: "x", visibility: "personal", contextMode: "task",
    timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  const personal: RunAudience = { visibility: "personal", platform: "web", audience: "direct", chatId: shared };
  const team: RunAudience = { ...personal, visibility: "org" };
  const publicRoom: RunAudience = { visibility: "org", platform: "slack", audience: "public", chatId: room };
  const day = (n: number) => new Date(Date.UTC(2026, 8, 1, 9) + n * 86_400_000);
  await finishedRun(reminder.id, shared, day(0)); // before the record existed: never shown
  for (let n = 1; n <= 4; n++) await finishedRun(reminder.id, shared, day(n), personal, n === 3 ? "failed" : "done");
  // Many newer runs for another audience in the same chat must not crowd the matching ones out.
  for (let n = 5; n < 30; n++) await finishedRun(reminder.id, shared, day(n), team);
  await finishedRun(reminder.id, elsewhere, day(30), { ...personal, platform: "whatsapp", chatId: elsewhere });
  // A record naming another chat than the one the run was written to is not trusted.
  await finishedRun(reminder.id, elsewhere, day(31), personal);
  await finishedRun(reminder.id, room, day(32), publicRoom);
  const none = randomUUID();
  const days = async (audience: RunAudience) => (await recentRunOutcomes(reminder.id, none, audience))
    .map((run) => [Math.round((run.runAt.getTime() - day(0).getTime()) / 86_400_000), run.outcome]);

  assert.deepEqual(await days(personal), [[4, "succeeded"], [3, "failed"], [2, "succeeded"]]);
  assert.deepEqual(await days(team), [[29, "succeeded"], [28, "succeeded"], [27, "succeeded"]]);
  assert.deepEqual(await days({ ...personal, platform: "whatsapp", chatId: elsewhere }), [[30, "succeeded"]]);
  assert.deepEqual(await days(publicRoom), [[32, "succeeded"]]);
  // The same Slack room after it became shared, or privately classified, is another audience.
  assert.deepEqual(await days({ ...publicRoom, audience: "external" }), []);
  assert.deepEqual(await days({ ...publicRoom, audience: "private" }), []);
  // The task's current target and visibility do not reassign recorded runs.
  await db.update(tables.reminder).set({ chatId: elsewhere, visibility: "org" }).where(eq(tables.reminder.id, reminder.id)).returning().then(([row]) => requireRow(row));
  assert.deepEqual(await days(personal), [[4, "succeeded"], [3, "failed"], [2, "succeeded"]]);
});

test("recall records each run's audience and shows only matching runs across personal↔org and Web→WhatsApp moves", async (t) => {
  const phoneNumberId = "100000000000077";
  t.mock.property(process, "env", {
    ...process.env, WAKA_LOCAL_BLOB_DIR: memoryDir,
    WHATSAPP_PHONE_NUMBER_ID: phoneNumberId, WHATSAPP_DISPLAY_NUMBER: "+1 555 000 0077", WHATSAPP_ACCESS_TOKEN: "test-access",
    WHATSAPP_APP_SECRET: "test-secret", WHATSAPP_VERIFY_TOKEN: "test-verify",
  });
  const waUserId = "5511987650077";
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId, boundAt: new Date(), teamNumber: "15550000077" });
  const whatsappChat = (await ensureChat({ platform: "whatsapp", channelId: whatsappThreadId(phoneNumberId, waUserId), threadRootId: memberId, organizationId: orgId, chatType: "p2p" })).id;
  const reminder = await createReminder({
    organizationId: orgId, createdByUserId: userId, chatId, title: "Moving watch", instruction: "Check the vendor.", visibility: "personal",
    contextMode: "task", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  // A run from before audiences were recorded, in the same chat.
  await finishedRun(reminder.id, chatId, new Date(Date.UTC(2026, 9, 1, 9)));
  const base = Math.floor(Date.now() / 60_000) * 60_000;
  let minutesAgo = 29;
  const slots: number[] = [];
  /** One due run to the destination, recalled with its own grant like Eve does at turn start; returns run numbers shown. */
  async function run(visibility: "personal" | "org", destination: string) {
    const slot = new Date(base - minutesAgo-- * 60_000);
    slots.push(slot.getTime());
    await db.$client.query(`UPDATE reminder SET "chatId" = $3, visibility = $4, "contextMode" = 'task', kind = 'interval', "everyMinutes" = 60,
      weekdays = '{}', "minuteOfDay" = NULL, "localStart" = $2::timestamptz AT TIME ZONE "timeZone", "nextRunAt" = $2::timestamptz AT TIME ZONE 'UTC'
      WHERE id = $1`, [reminder.id, slot, destination, visibility]);
    const sends: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    // Claim it as if at its slot, so each run's recorded time names its own minute.
    await dispatchDueReminders(async (job) => { sends.push(job); }, new Date(slot.getTime() + 30_000), { reminderIds: [reminder.id] });
    const sent = sends.find((job) => job.target.chatRowId === destination);
    assert.ok(sent, `a run to ${destination}`);
    const grant = await memoryGrant("task", { current: sent.auth }, signal());
    assert.ok(grant);
    const recalled = await taskMemory.provider.recall["turn.started"]({
      session: { id: "s", auth: { current: sent.auth, initiator: sent.auth } }, abortSignal: signal(), messages: [], operationId: randomUUID(),
      memory: { slot: "task", scope: { key: randomUUID(), namespace: "test", value: grant.scope } }, turn: { id: "t", input: [], sequence: 0 },
    } as never);
    const text = recalled?.messages.find((message) => message.id === "task-recent-runs")?.content ?? "";
    assert.match(sent.text, /recalled with task memory/);
    const segment = String((sent.auth.attributes as Record<string, unknown>).scheduledSegmentId);
    await db.update(tables.message).set({ status: "done", finishedAt: new Date() }).where(eq(tables.message.id, segment)).returning().then(([row]) => requireRow(row));
    const shown = text.split("\n").filter((line) => line.startsWith("- ")).map((line) => {
      const at = slots.findIndex((time) => line.includes(new Date(time).toISOString().slice(11, 16)));
      return at + 1;
    });
    return { shown, none: /none finished yet/.test(text), scope: grant.scope };
  }

  const r1 = await run("personal", chatId);
  assert.deepEqual([r1.none, r1.shown], [true, []]);
  assert.deepEqual(r1.scope, [orgId, reminder.id, "personal", "web", "direct", chatId]);
  assert.deepEqual((await run("personal", chatId)).shown, [1]); // the same audience, consecutive runs
  const r3 = await run("org", chatId); // same chat, now a team task
  assert.deepEqual([r3.none, r3.shown], [true, []]);
  assert.deepEqual(r3.scope, [orgId, reminder.id, "org", "web", "direct", chatId]);
  assert.deepEqual((await run("org", chatId)).shown, [3]);
  assert.deepEqual((await run("personal", chatId)).shown, [2, 1]); // back to personal: only the personal runs
  const r6 = await run("personal", whatsappChat); // Web → WhatsApp
  assert.deepEqual([r6.none, r6.shown], [true, []]);
  assert.deepEqual(r6.scope, [orgId, reminder.id, "personal", "whatsapp", "direct", whatsappChat]);
  assert.deepEqual((await run("personal", chatId)).shown, [5, 2, 1]); // back on Web: the latest three matching
  // Each run's trigger carries the audience it was recorded with; the run from before the record has none.
  const recorded = await db.$client.query(`SELECT parts->0->'data'->'audience' AS audience FROM message m JOIN reminder_occurrence o ON o."messageId" = m.id
    WHERE o."reminderId" = $1 ORDER BY o."executedAt"`, [reminder.id]);
  assert.equal(recorded.rows[0].audience, null);
  assert.deepEqual(recorded.rows.slice(1).map((row) => `${row.audience.visibility}/${row.audience.platform}`),
    ["personal/web", "personal/web", "org/web", "org/web", "personal/web", "personal/whatsapp", "personal/web"]);
  await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberId));
});

test("a dispatch scoped to its own tasks leaves other due tasks for their own run", async () => {
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
  const due = (title: string) => createReminder({
    organizationId: orgId, createdByUserId: userId, chatId, title, instruction: "x", visibility: "personal", contextMode: "task",
    timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000),
  });
  const mine = await due("Mine");
  const theirs = await due("Theirs"); // stands in for a task another test file created in the same database
  const sends: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async (job) => { sends.push(job); }, undefined, { reminderIds: [mine.id] });
  assert.deepEqual(sends.map((job) => job.title), ["Mine"]);
  const untouched = await db.query.reminder.findFirst({ where: { id: theirs.id }, with: { occurrences: true } }).then(requireRow);
  assert.equal(untouched.status, "active");
  assert.deepEqual(untouched.occurrences, []);
  await db.update(tables.message).set({ status: "done", finishedAt: new Date() })
    .where(eq(tables.message.id, String((sends[0].auth.attributes as Record<string, unknown>).scheduledSegmentId))).returning().then(([row]) => requireRow(row));
  await db.update(tables.reminder).set({ status: "cancelled" }).where(eq(tables.reminder.id, theirs.id)).returning().then(([row]) => requireRow(row));
});

test("update_scheduled_task lets the creator update instruction on their own Slack/WhatsApp/Telegram task, keeps budget approval, and blocks admins who cannot open the chat", async () => {
  const adminUserId = randomUUID();
  const adminMemberId = randomUUID();
  await db.insert(tables.user).values({ id: adminUserId, name: "Workspace Admin", email: `${adminUserId}@example.test`, emailVerified: true, locale: "en", timeZone: "UTC" });
  await db.insert(tables.member).values({ id: adminMemberId, organizationId: orgId, userId: adminUserId, role: "admin" });
  try {
    const slackChat = await ensureChat({ platform: "slack", channelId: `slack:C_${randomUUID()}:t1`, threadRootId: "t1", organizationId: orgId, chatType: "group" });
    const waChat = await ensureChat({ platform: "whatsapp", channelId: `whatsapp:p2p:${randomUUID()}`, threadRootId: "", organizationId: orgId, chatType: "p2p" });
    const tgChat = await ensureChat({ platform: "telegram", channelId: `telegram:p2p:${randomUUID()}`, threadRootId: "", organizationId: orgId, chatType: "p2p" });
    await db.insert(tables.slackConnection).values({
      organizationId: orgId,
      slackTeamId: `T_${randomUUID().slice(0, 8)}`,
      slackTeamName: "Slack Test Workspace",
      appId: "A_TEST",
      botTokenSealed: "test-enc-token",
      botUserId: "U_BOT",
    });

    const slackTask = await createReminder({
      organizationId: orgId,
      createdByUserId: userId,
      chatId: slackChat.id,
      visibility: "personal",
      title: "Viewing reminder",
      instruction: "Remind me about the apartment viewing on Tuesday at 15:00.",
      timeZone: "UTC",
      schedule: { kind: "once", at: "2027-01-06T15:00" },
    });
    const budgetedSlackTask = await createReminder({
      organizationId: orgId,
      createdByUserId: userId,
      chatId: slackChat.id,
      visibility: "org",
      aisaBudgetMicros: 500_000,
      title: "Budgeted Slack check",
      instruction: "Original budgeted Slack instruction.",
      timeZone: "UTC",
      schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
    });
    const waTask = await createReminder({
      organizationId: orgId,
      createdByUserId: userId,
      chatId: waChat.id,
      visibility: "personal",
      title: "WhatsApp reminder",
      instruction: "Original WhatsApp instruction.",
      timeZone: "UTC",
      schedule: { kind: "once", at: "2027-01-06T15:00" },
    });
    const tgTask = await createReminder({
      organizationId: orgId,
      createdByUserId: userId,
      chatId: tgChat.id,
      visibility: "personal",
      title: "Telegram reminder",
      instruction: "Original Telegram instruction.",
      timeZone: "UTC",
      schedule: { kind: "once", at: "2027-01-06T15:00" },
    });

    const toolsFor = (actorAuth: ReturnType<typeof memberAuth>) => {
      const session = { auth: { current: actorAuth } };
      const ctx = { session, now: new Date(), memo: async (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext;
      return { tools: reminderTools(ctx), toolCtx: { session } as unknown as ToolContext, session };
    };

    const creatorSession = toolsFor(auth);
    const creatorTools = await creatorSession.tools;
    assert.ok(creatorTools);
    assert.match(creatorTools.update_scheduled_task.description ?? "", /only the creator can edit instruction/i);
    const updateApproval = creatorTools.update_scheduled_task.approval;
    assert.ok(updateApproval && "request" in updateApproval && typeof updateApproval.request === "function");

    // 1. Creator updates both schedule and instruction of their own Slack, WhatsApp, and Telegram tasks
    // without private_chat_task denial, gated by explicit user approval.
    const approvedCreatorCtx = { ...creatorSession.toolCtx, approval: { responder: { type: "user", id: userId } } } as unknown as ToolContext;
    const slackPatch = {
      id: slackTask.id,
      schedule: { kind: "once" as const, at: "2027-01-07T10:00" },
      instruction: "Remind me about the apartment viewing on Wednesday at 10:00.",
    };
    assert.equal(await updateApproval.request({ toolInput: slackPatch, session: creatorSession.session } as never), "user-approval");
    await assert.rejects(async () => creatorTools.update_scheduled_task.execute(slackPatch, creatorSession.toolCtx), /requires the user's approval/);
    const updatedSlack = await creatorTools.update_scheduled_task.execute(slackPatch, approvedCreatorCtx);
    assert.ok("task" in updatedSlack);
    assert.equal(updatedSlack.task.instruction, slackPatch.instruction);

    for (const [task, nextText] of [
      [waTask, "Updated WhatsApp instruction."],
      [tgTask, "Updated Telegram instruction."],
    ] as const) {
      const patch = { id: task.id, instruction: nextText };
      assert.equal(await updateApproval.request({ toolInput: patch, session: creatorSession.session } as never), "user-approval");
      await assert.rejects(async () => creatorTools.update_scheduled_task.execute(patch, creatorSession.toolCtx), /requires the user's approval/);
      const result: unknown = await creatorTools.update_scheduled_task.execute(patch, approvedCreatorCtx);
      assert.ok(result && typeof result === "object" && "task" in result);
      assert.equal((result.task as { instruction: string }).instruction, nextText);
    }

    // 2. Creator editing instruction of a budgeted Slack task still requires user approval.
    const budgetPatch = { id: budgetedSlackTask.id, instruction: "New budgeted Slack instruction." };
    assert.equal(await updateApproval.request({ toolInput: budgetPatch, session: creatorSession.session } as never), "user-approval");
    await assert.rejects(
      async () => creatorTools.update_scheduled_task.execute(budgetPatch, creatorSession.toolCtx),
      /requires the user's approval/,
    );

    // 3. Slack does not confirm that this admin can open the creator's channel, so they cannot edit the instruction (room-access.test.ts).
    const adminSession = toolsFor(memberAuth("waka-web", { orgId, userId: adminUserId, memberId: adminMemberId }, { webThreadId: webThreadId(adminMemberId) }));
    const adminTools = await adminSession.tools;
    assert.ok(adminTools);
    const adminApproval = adminTools.update_scheduled_task.approval;
    assert.ok(adminApproval && "request" in adminApproval && typeof adminApproval.request === "function");
    const approvedAdminCtx = { ...adminSession.toolCtx, approval: { responder: { type: "user", id: adminUserId } } } as unknown as ToolContext;
    const outside = await adminApproval.request({ toolInput: budgetPatch, session: adminSession.session } as never);
    assert.match(String(typeof outside === "object" && "reason" in outside ? outside.reason : ""), /admin who can open its Slack or Teams channel/);
    await assert.rejects(async () => adminTools.update_scheduled_task.execute(budgetPatch, approvedAdminCtx), /admin who can open its Slack or Teams channel/);

    // 4. A team task in the creator's private chat can use personal accounts, so an admin cannot change its instruction.
    await db.update(tables.reminder).set({ chatId: waChat.id }).where(eq(tables.reminder.id, budgetedSlackTask.id));
    const privatePatch = { id: budgetedSlackTask.id, instruction: "Read the creator's mail." };
    const denied = await adminApproval.request({ toolInput: privatePatch, session: adminSession.session } as never);
    assert.equal(typeof denied === "object" && denied.type, "denied");
    assert.match(String(typeof denied === "object" && "reason" in denied ? denied.reason : ""), /private_chat_task/);
    await assert.rejects(async () => adminTools.update_scheduled_task.execute(privatePatch, approvedAdminCtx), /private_chat_task/);

    // 5. The same holds when the task moved there after the admin's edit was checked.
    const locked = requireRow(await db.query.reminder.findFirst({ where: { id: budgetedSlackTask.id } }));
    const recheck = (actorUserId: string, chatId: string, openChatId = slackChat.id) => transaction((tx) => assertLockedReminderUpdateAllowed(
      tx, { organizationId: orgId, userId: actorUserId, role: "admin", openChatId }, { ...locked, chatId }, { instruction: privatePatch.instruction }));
    await assert.rejects(recheck(adminUserId, waChat.id), { code: "private_chat_task" });
    await assert.rejects(recheck(adminUserId, slackChat.id, "another-channel"), { code: "room_access_required" });
    await recheck(adminUserId, slackChat.id);
    await recheck(userId, waChat.id);
  } finally {
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, adminUserId));
  }
});
