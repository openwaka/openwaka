import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, before, test, type TestContext } from "node:test";
import { createReminder, db, ensureChat, tables, telegramThreadId, whatsappThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { getReminderDetailForOrg, runReminderNowForOrg } from "../../lib/api/reminders-api";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import { dispatchDueReminders } from "./scheduled-run";
import { teamsWorkspace } from "./teams-room-fixture";
import { teamsDestination } from "./teams-scheduled";

const LINE = "+14155550100", PHONE = "100000000000099";

// tsx loads the channels as CommonJS. Chat SDK exposes only its import condition.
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
let reminderSender: typeof import("../schedules/reminders").reminderSender;
before(async () => { ({ reminderSender } = await import("../schedules/reminders")); });
after(async () => {
  hook.deregister();
  await db.$client.end();
});

type App = "slack" | "teams" | "telegram" | "whatsapp" | "imessage";
const destinations: { name: string; app: App; shared?: true; disconnected: string }[] = [
  { name: "a Slack channel", app: "slack", shared: true, disconnected: "slack_not_configured" },
  { name: "a Slack DM", app: "slack", disconnected: "slack_not_configured" },
  { name: "a Teams channel", app: "teams", shared: true, disconnected: "teams_recipient_unavailable" },
  { name: "a private Teams chat", app: "teams", disconnected: "teams_recipient_unavailable" },
  { name: "Telegram", app: "telegram", disconnected: "telegram_not_linked" },
  { name: "WhatsApp", app: "whatsapp", disconnected: "whatsapp_not_linked" },
  { name: "iMessage", app: "imessage", disconnected: "imessage_not_linked" },
];

/** A member linked in every chat app, and an admin of the same team. */
async function setup(t: TestContext) {
  const f = await teamsWorkspace(t);
  const { orgId, userId, memberId } = f;
  Object.assign(process.env, {
    TELEGRAM_BOT_TOKEN: "123456:test", LINQ_API_KEY: "test", LINQ_WEBHOOK_SECRET: "test", LINQ_PHONE_NUMBER: LINE,
    WHATSAPP_PHONE_NUMBER_ID: PHONE, WHATSAPP_DISPLAY_NUMBER: "100", WHATSAPP_ACCESS_TOKEN: "test",
    WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test",
  });
  invalidateSlackConnections();
  const admin = await makeTestUser();
  t.after(() => dropTestUsers([admin]));
  await makeTestMember(orgId, admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  const boundAt = new Date(), number = String(randomInt(1e9, 1e10));
  const telegramUserId = number, waUserId = "551" + number, imessageThread = "linq:" + randomUUID();
  await db.insert(tables.telegramBinding).values({ memberId, telegramUserId, boundAt });
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId, boundAt, teamNumber: "100" });
  await db.insert(tables.imessageBinding).values({ memberId, handle: "+1" + number, threadId: imessageThread, line: LINE, boundAt });
  const address = (app: App, shared?: boolean) => ({
    slack: shared ? "CPUBLIC:123.456" : "DMEMBER",
    teams: teamsDestination(f.context(shared ? "channel" : "personal").session.auth.current.attributes)!.channelId,
    telegram: telegramThreadId(telegramUserId), whatsapp: whatsappThreadId(PHONE, waUserId), imessage: imessageThread,
  })[app];
  const add = async (app: App, shared?: boolean) => {
    const chat = await ensureChat({ organizationId: orgId, platform: app, channelId: address(app, shared),
      threadRootId: memberId, chatType: shared ? "group" : "p2p" });
    return createReminder({ organizationId: orgId, createdByUserId: userId, chatId: chat.id, visibility: shared ? "org" : "personal",
      title: "Digest", instruction: "Summarize the orders", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] } });
  };
  /** One tick of the real scheduler and sender. Only the hand-over to Eve is recorded instead. */
  const tick = async (id: string) => {
    const sent: { text: string; trigger: unknown; threadId: unknown }[] = [];
    const to = () => ({ send: async (text: string, { auth }: { auth: { attributes: Record<string, unknown> } }) => {
      sent.push({ text, trigger: auth.attributes.scheduledTrigger, threadId: auth.attributes.threadId });
    } });
    await dispatchDueReminders(reminderSender(to as never), undefined, { reminderIds: [id] });
    return sent;
  };
  const creator = { organizationId: orgId, userId, role: "member" };
  const run = (id: string, actor: Omit<typeof creator, "userId"> & { userId: string } = creator) => runReminderNowForOrg(actor, id);
  const lastRun = async (id: string) => (await getReminderDetailForOrg(creator, id))!.runs[0]!;
  return { f, address, add, tick, run, lastRun, creator, admin: { organizationId: orgId, userId: admin, role: "admin" } };
}

const unlink = async (app: App, { orgId, memberId }: { orgId: string; memberId: string }) => {
  if (app === "slack") await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId));
  else if (app === "teams") await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.organizationId, orgId));
  else if (app === "telegram") await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, memberId));
  else if (app === "whatsapp") await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberId));
  else await db.delete(tables.imessageBinding).where(eq(tables.imessageBinding.memberId, memberId));
  invalidateSlackConnections();
};

for (const { name, app, shared, disconnected } of destinations) {
  test(`the creator runs a task for ${name} now, through the checks of a scheduled run`, async t => {
    const { f, address, add, tick, run, lastRun, admin } = await setup(t);
    const task = await add(app, shared);
    // An admin sees a team task and may pause it, but running it stays with its creator. A personal one is not visible.
    assert.deepEqual(await run(task.id, admin), { ok: false, error: shared ? "private_chat_task" : "not_found" });
    assert.deepEqual(await tick(task.id), []);

    const first = await run(task.id);
    assert.ok(first.ok && !first.reused, JSON.stringify(first));
    const again = await run(task.id);
    assert.ok(again.ok && again.reused && again.occurrenceId === first.occurrenceId, "a repeat within a minute is the same run");
    const sent = await tick(task.id);
    assert.deepEqual(sent.map(({ trigger, threadId }) => [trigger, threadId]), [["manual", address(app, shared)]]);
    assert.match(sent[0]!.text, /Summarize the orders/);
    assert.deepEqual(await tick(task.id), []);
    const stored = await db.query.reminder.findFirst({ where: { id: task.id } });
    assert.deepEqual([stored?.nextRunAt, stored?.status], [task.nextRunAt, "active"], "the schedule stays as it was");

    const cut = await add(app, shared);
    await unlink(app, f);
    await run(cut.id);
    assert.deepEqual(await tick(cut.id), [], "nothing is sent through a disconnected app");
    const failed = await lastRun(cut.id);
    assert.deepEqual([failed.trigger, failed.status, failed.reason], ["manual", "failed", disconnected]);
  });

  test(`nobody runs a task for ${name} once its creator left the team`, async t => {
    const { f, add, tick, run, admin } = await setup(t);
    const queued = await add(app, shared), later = await add(app, shared);
    assert.ok((await run(queued.id)).ok);
    await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
    assert.deepEqual(await tick(queued.id), [], "a run that was already requested is not sent");
    assert.deepEqual(await run(later.id), { ok: false, error: "not_found" });
    assert.equal((await run(later.id, admin)).ok, false);
    assert.deepEqual(await tick(later.id), []);
  });
}

test("a manual run is refused in a Slack channel that outsiders joined without permission", async t => {
  const { f, add, tick, run, lastRun } = await setup(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  const task = await add("slack", true);
  f.room.external = true;
  assert.ok((await run(task.id)).ok);
  assert.deepEqual(await tick(task.id), []);
  assert.deepEqual([(await lastRun(task.id)).status, (await lastRun(task.id)).reason], ["failed", "slack_task_audience_unavailable"]);
});

test("a manual run is refused in a Teams channel that a guest joined", async t => {
  const { f, add, tick, run, lastRun } = await setup(t);
  const task = await add("teams", true);
  f.state.mode = "guest";
  assert.ok((await run(task.id)).ok);
  assert.deepEqual(await tick(task.id), []);
  assert.equal((await lastRun(task.id)).reason, "teams_recipient_unavailable");
});
