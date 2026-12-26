import { createReminder, db, requireRow, tables, whereSql } from "@waka/db";

import { and, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setSessionResolverForTests } from "../auth/session-user";
import { GET as listReminders } from "../../app/api/orgs/[orgId]/reminders/route";
import {
  DELETE as cancelReminderRoute,
  GET as getReminder,
  PATCH as patchReminder,
} from "../../app/api/orgs/[orgId]/reminders/[reminderId]/route";
import { POST as runReminder } from "../../app/api/orgs/[orgId]/reminders/[reminderId]/run/route";

const orgId = randomUUID();
const alice = randomUUID();
const bob = randomUUID();

let reminderId = "";

function as(userId: string) {
  setSessionResolverForTests(async () => userId);
}

function req(method = "GET", body?: unknown) {
  return new Request("http://localhost/api/orgs/x", {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

after(async () => {
  setSessionResolverForTests();
  await db.delete(tables.reminderOccurrence).where(whereSql("reminderOccurrence", { reminder: { organizationId: orgId } }));
  await db.delete(tables.reminder).where(eq(tables.reminder.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [alice, bob]));
  await db.$client.end();
});

before(async () => {
  for (const [id, email] of [
    [alice, `alice_${alice}@example.com`],
    [bob, `bob_${bob}@example.com`],
  ] as const) {
    await db.insert(tables.user).values({ id, name: id.slice(0, 8), email });
  }
  await db.insert(tables.organization).values({ id: orgId, name: "Privacy Org", slug: `privacy-${orgId.slice(0, 8)}` });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: alice, role: "member" });
  // Even an admin like Bob cannot see other users' private chat tasks or reminders.
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: bob, role: "admin" });

  const reminder = await createReminder({
    organizationId: orgId,
    visibility: "personal",
    createdByUserId: alice,
    title: "Alice private reminder",
    instruction: "secret",
    timeZone: "Asia/Shanghai",
    schedule: { kind: "once", at: "2099-01-01T09:00" },
  });
  reminderId = reminder.id;
});

describe("reminders are the creator's own", () => {
  it("hides Alice's reminder from Bob's list, shows it to Alice", async () => {
    as(bob);
    const bobList = await listReminders(req(), { params: Promise.resolve({ orgId }) });
    const bobItems = ((await bobList.json()) as { items: Array<{ id: string }> }).items;
    assert.equal(bobItems.some((item) => item.id === reminderId), false);

    as(alice);
    const aliceList = await listReminders(req(), { params: Promise.resolve({ orgId }) });
    const aliceItems = ((await aliceList.json()) as { items: Array<{ id: string }> }).items;
    assert.equal(aliceItems.some((item) => item.id === reminderId), true);
  });

  it("returns 404 to Bob for get, update, run and cancel", async () => {
    const params = { params: Promise.resolve({ orgId, reminderId }) };
    as(bob);
    assert.equal((await getReminder(req(), params)).status, 404);
    assert.equal((await patchReminder(req("PATCH", { title: "hijacked" }), params)).status, 404);
    assert.equal(
      (await patchReminder(req("PATCH", { title: "taken over" }), params)).status,
      404,
    );
    assert.equal((await runReminder(req("POST"), params)).status, 404);
    assert.equal((await cancelReminderRoute(req("DELETE"), params)).status, 404);

    const stored = await db.query.reminder.findFirst({ where: { id: reminderId } }).then(requireRow);
    assert.equal(stored.title, "Alice private reminder");
    assert.equal(stored.status, "active");
    assert.equal(await db.$count(tables.reminderOccurrence, eq(tables.reminderOccurrence.reminderId, reminderId)), 0);
  });

  it("lets Alice get, update, run and cancel her reminder", async () => {
    const params = { params: Promise.resolve({ orgId, reminderId }) };
    as(alice);
    assert.equal((await getReminder(req(), params)).status, 200);
    const patched = await patchReminder(req("PATCH", { title: "renamed" }), params);
    assert.equal(patched.status, 200);
    assert.equal(((await patched.json()) as { reminder: { title: string } }).reminder.title, "renamed");
    // Her own WhatsApp is unlinked, so Run now returns 400 (channel_not_connected) instead of 404.
    const ran = await runReminder(req("POST"), params);
    assert.equal(ran.status, 400);
    assert.equal(((await ran.json()) as { error: string }).error, "channel_not_connected");
    const cancelled = await cancelReminderRoute(req("DELETE"), params);
    assert.equal(cancelled.status, 200);
  });
});

describe("private chat tasks", () => {
  const DM_TEXT = `DM-${randomUUID()}`;
  const GROUP_TEXT = `GROUP-${randomUUID()}`;

  /** A task created in chat without a creator, with one completed run that sent a message. */
  async function chatTask(chatType: "p2p" | "group", text: string) {
    const chat = await db
      .insert(tables.chat)
      .values({
        organizationId: orgId,
        platform: "whatsapp",
        channelId: `${chatType}-${randomUUID()}`,
        chatType,
      })
      .returning()
      .then(([row]) => requireRow(row));
    const reminder = await createReminder({
      organizationId: orgId,
      // Match chat-created tasks: group chats create team tasks, and private chats create ownerless personal tasks visible only to admins.
      visibility: chatType === "group" ? "org" : "personal",
      chatId: chat.id,
      title: `${chatType} task`,
      instruction: `instruction ${chatType}`,
      timeZone: "Asia/Shanghai",
      schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1, 2, 3, 4, 5, 6, 7] },
    });
    const turnId = randomUUID();
    await db.insert(tables.message).values({ id: turnId, turnId, organizationId: orgId, chatId: chat.id, role: "user", parts: [] });
    await db.insert(tables.message).values({
        id: randomUUID(),
        turnId,
        organizationId: orgId,
        chatId: chat.id,
        role: "assistant",
        status: "done",
        parts: [
          { type: "tool-post_message", toolCallId: "p", state: "output-available", input: { message: text }, output: {} },
          { type: "tool-sendFile", toolCallId: "f", state: "output-available", input: {}, output: { filename: `${text}.pdf` } },
        ],
      });
    await db
      .insert(tables.reminderOccurrence)
      .values({
        reminderId: reminder.id,
        scheduledAt: new Date(),
        status: "executed",
        executedAt: new Date(),
        messageId: turnId,
      });
    return reminder.id;
  }

  async function listed(userId: string) {
    as(userId);
    const res = await listReminders(req(), { params: Promise.resolve({ orgId }) });
    return (await res.json()) as { items: Array<{ id: string; runs: Array<{ status: string; messages: string[]; files: string[] }> }> };
  }

  it("shows an admin the run status of a DM task but not what was sent, unlike a group task", async () => {
    const dmId = await chatTask("p2p", DM_TEXT);
    const groupId = await chatTask("group", GROUP_TEXT);
    const body = await listed(bob);
    const dm = body.items.find((item) => item.id === dmId);
    const group = body.items.find((item) => item.id === groupId);
    assert.equal(dm?.runs[0]?.status, "delivered");
    assert.deepEqual(dm?.runs[0]?.messages, []);
    assert.deepEqual(dm?.runs[0]?.files, []);
    assert.equal(JSON.stringify(body).includes(DM_TEXT), false);
    assert.deepEqual(group?.runs[0]?.messages, [GROUP_TEXT]);
  });

  it("lets an admin pause, resume, retitle and cancel a DM task, but not change its instruction or run it now", async () => {
    const dmId = await chatTask("p2p", DM_TEXT);
    const params = { params: Promise.resolve({ orgId, reminderId: dmId }) };
    as(bob);
    const changed = await patchReminder(req("PATCH", { instruction: "summarize everything they said" }), params);
    assert.equal(changed.status, 400);
    assert.equal(((await changed.json()) as { error: string }).error, "private_chat_task");
    const ran = await runReminder(req("POST"), params);
    assert.equal(ran.status, 400);
    assert.equal(((await ran.json()) as { error: string }).error, "private_chat_task");
    assert.equal(await db.$count(tables.reminderOccurrence, and(eq(tables.reminderOccurrence.reminderId, dmId), eq(tables.reminderOccurrence.status, "pending"))), 0);
    // The form may send the same instruction back while changing only the title.
    const renamed = await patchReminder(req("PATCH", { title: "renamed", instruction: "instruction p2p" }), params);
    assert.equal(renamed.status, 200);
    assert.equal((await patchReminder(req("PATCH", { status: "paused" }), params)).status, 200);
    assert.equal((await patchReminder(req("PATCH", { status: "active" }), params)).status, 200);
    const stored = await db.query.reminder.findFirst({ where: { id: dmId } }).then(requireRow);
    assert.equal(stored.instruction, "instruction p2p");
    assert.equal(stored.title, "renamed");
    assert.equal((await cancelReminderRoute(req("DELETE"), params)).status, 200);
  });

  it("lets the creator edit the instruction of their own Slack and private-chat tasks and run them now, while blocking admins who cannot open the chat", async () => {
    const slackChat = await db
      .insert(tables.chat)
      .values({
        organizationId: orgId,
        platform: "slack",
        channelId: `slack:C-${randomUUID()}`,
        chatType: "group",
      })
      .returning()
      .then(([row]) => requireRow(row));
    const waDm = await db
      .insert(tables.chat)
      .values({
        organizationId: orgId,
        platform: "whatsapp",
        channelId: `wa-dm-${randomUUID()}`,
        chatType: "p2p",
      })
      .returning()
      .then(([row]) => requireRow(row));

    const slackTask = await createReminder({
      organizationId: orgId,
      createdByUserId: alice,
      visibility: "org",
      chatId: slackChat.id,
      title: "Apartment viewing",
      instruction: "Remind me about Tuesday 3pm viewing.",
      timeZone: "Asia/Shanghai",
      schedule: { kind: "once", at: "2027-01-06T15:00" },
    });
    const waTask = await createReminder({
      organizationId: orgId,
      createdByUserId: alice,
      visibility: "personal",
      chatId: waDm.id,
      title: "Personal check-in",
      instruction: "Original WhatsApp instruction.",
      timeZone: "Asia/Shanghai",
      schedule: { kind: "once", at: "2027-01-06T15:00" },
    });

    const slackParams = { params: Promise.resolve({ orgId, reminderId: slackTask.id }) };
    const waParams = { params: Promise.resolve({ orgId, reminderId: waTask.id }) };

    // Slack does not confirm that an admin (Bob) can open the channel, so he cannot change the instruction. The rest is his to edit.
    as(bob);
    const adminEdit = await patchReminder(req("PATCH", { instruction: "Admin rewrite" }), slackParams);
    assert.equal(adminEdit.status, 400);
    assert.equal(((await adminEdit.json()) as { error: string }).error, "room_access_required");
    assert.equal((await patchReminder(req("PATCH", { title: "Viewing", instruction: slackTask.instruction }), slackParams)).status, 200);
    assert.equal((await patchReminder(req("PATCH", { instruction: "Admin rewrite" }), waParams)).status, 404);
    const adminRun = await runReminder(req("POST"), slackParams);
    assert.equal(adminRun.status, 400);
    assert.equal(((await adminRun.json()) as { error: string }).error, "private_chat_task");

    // Creator (Alice) can edit the instruction on both her Slack and WhatsApp DM tasks.
    as(alice);
    const aliceSlackEdit = await patchReminder(
      req("PATCH", { instruction: "Remind me about Wednesday 10am viewing.", schedule: { kind: "once", at: "2027-01-07T10:00" } }),
      slackParams,
    );
    assert.equal(aliceSlackEdit.status, 200);
    assert.equal(((await aliceSlackEdit.json()) as { reminder: { instruction: string } }).reminder.instruction, "Remind me about Wednesday 10am viewing.");

    const aliceWaEdit = await patchReminder(req("PATCH", { instruction: "Updated WhatsApp instruction." }), waParams);
    assert.equal(aliceWaEdit.status, 200);
    assert.equal(((await aliceWaEdit.json()) as { reminder: { instruction: string } }).reminder.instruction, "Updated WhatsApp instruction.");

    // Retargeting remains blocked with private_chat_task even for the creator.
    const retarget = await patchReminder(req("PATCH", { chatId: null }), slackParams);
    assert.equal(retarget.status, 400);
    assert.equal(((await retarget.json()) as { error: string }).error, "private_chat_task");
    for (const [task, params] of [[slackTask, slackParams], [waTask, waParams]] as const) {
      assert.equal((await runReminder(req("POST"), params)).status, 201);
      assert.equal((await runReminder(req("POST"), params)).status, 200);
      const runs = await db.query.reminderOccurrence.findMany({ where: { reminderId: task.id } });
      assert.deepEqual(runs.map((run) => [run.trigger, run.triggeredByUserId]), [["manual", alice]]);
    }
  });
});
