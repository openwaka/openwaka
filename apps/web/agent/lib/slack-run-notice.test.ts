import { createReminder, db, ensureChat, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";

import { dispatchDueReminders } from "./scheduled-run";
import { placeholderEmail } from "./slack-member";
import { slackWorkspace } from "./slack-room-fixture";

after(() => db.$client.end());

const HOUR = 3_600_000;

/** A member's hourly digest in #partners, and every notice that reaches their DM. */
async function setup(t: TestContext) {
  const workspace = await slackWorkspace(t);
  const { orgId: organizationId, userId, memberId } = workspace;
  const dms: string[] = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1);
    if (operation === "conversations.open") return Response.json({ ok: true, channel: { id: "DCREATOR" } });
    if (operation !== "chat.postMessage") return fetch(input, init);
    const { channel, text } = Object.fromEntries(new URLSearchParams(String(init?.body)));
    assert.equal(channel, "DCREATOR");
    dms.push(text!);
    return Response.json({ ok: true, channel, ts: "1.1" });
  });
  const chat = await ensureChat({ organizationId, platform: "slack", channelId: "CROOM", threadRootId: memberId, chatType: "group" });
  const start = new Date("2026-09-01T00:00:00Z");
  const task = await createReminder({ organizationId, createdByUserId: userId, chatId: chat.id, visibility: "org", contextMode: "task",
    title: "R&D digest", instruction: "Summarize", timeZone: "UTC", schedule: { kind: "interval", everyMinutes: 60, start: "2026-09-01T01:00" }, now: start });
  let slot = start.getTime();
  /** Runs the next slot and returns whether it started. */
  async function tick() {
    slot += HOUR;
    const { length } = dms;
    let started = false;
    await dispatchDueReminders(async ({ auth }) => {
      started = true;
      await db.update(tables.message).set({ status: "done" }).where(eq(tables.message.id, String(Reflect.get(auth.attributes, "scheduledSegmentId"))));
    }, new Date(slot + 5_000), { reminderIds: [task.id] });
    return { started, dms: dms.slice(length) };
  }
  return { ...workspace, task, tick };
}

test("a task that cannot run tells its creator why, once for each cause until a run succeeds", async t => {
  const f = await setup(t);
  assert.deepEqual(await f.tick(), { started: true, dms: [] });
  f.room.archived = true;
  const first = await f.tick();
  assert.equal(first.started, false);
  assert.equal(first.dms.length, 1);
  const [about, link] = first.dms[0]!.split("\n\n");
  assert.equal(about, "“R&amp;D digest” couldn’t run because <#CROOM> is archived. To get the results here from now on, reply “Send R&amp;D digest here”.");
  assert.match(link!, new RegExp(`^<https?://[^|]+/reminders/${f.task.id}\\?tab=runs&run=[\\w-]+&org=${f.orgId}\\|View this run>$`));
  assert.deepEqual(await f.tick(), { started: false, dms: [] });
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.organizationId, f.orgId));
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  Object.assign(f.room, { archived: false, external: true, members: ["UBOT", "ULISTENER", "USENDER"] });
  assert.match((await f.tick()).dms.join(), /couldn’t run because an admin paused Waka in channels with people from outside\./);
  Object.assign(f.room, { external: false });
  assert.deepEqual(await f.tick(), { started: true, dms: [] });
  f.room.joined = false;
  assert.match((await f.tick()).dms.join(), /because Waka is not in <#CROOM> any more\./);
});

test("a channel that people from outside joined, or whose readers cannot be checked, is named as the cause", async t => {
  const f = await setup(t);
  f.room.external = true;
  assert.match((await f.tick()).dms.join(), /because <#CROOM> now includes people from outside your company\./);
  f.room.external = false;
  assert.equal((await f.tick()).started, true);
  f.room.guest = true;
  assert.match((await f.tick()).dms.join(), /because I couldn’t confirm that only your team can read <#CROOM>\. Check it for guests/);
});

test("the notice speaks the creator's language and has no link for somebody who only uses Slack", async t => {
  const f = await setup(t);
  const { slackTeamId } = (await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }))!;
  await db.update(tables.user).set({ email: placeholderEmail(slackTeamId, "USENDER"), emailVerified: false, locale: "zh" }).where(eq(tables.user.id, f.userId));
  f.room.archived = true;
  assert.deepEqual((await f.tick()).dms, ["「R&amp;D digest」没能运行，因为<#CROOM> 已归档。 想以后把结果发到这里，回复「把 R&amp;D digest 改发到这里」。"]);
});

test("nobody is told when Slack is disconnected or the creator has left the team", async t => {
  const f = await setup(t);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, f.orgId));
  assert.deepEqual(await f.tick(), { started: false, dms: [] });
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  assert.deepEqual(await f.tick(), { started: false, dms: [] });
});
