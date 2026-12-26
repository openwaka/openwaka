import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createReminder, db, ensureChat, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { DynamicContext, ToolContext } from "eve/tools";

import { getReminderRoomForOrg, updateReminderForOrg } from "../../lib/api/reminders-api";
import { reminderTools } from "../tools/reminders";
import { slackWorkspace } from "./slack-room-fixture";
import { teamsWorkspace } from "./teams-room-fixture";
import { teamsDestination } from "./teams-scheduled";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

/** The fixture's member is an admin, and a teammate created the task. */
async function teammatesTask(t: Parameters<typeof slackWorkspace>[0], f: { orgId: string; userId: string; memberId: string }, platform: "slack" | "teams", channelId: string) {
  const { orgId, userId } = f, creator = randomUUID();
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await db.insert(tables.user).values({ id: creator, name: "Creator", email: creator + "@example.test", emailVerified: true });
  t.after(() => dropTestUsers([creator]));
  await makeTestMember(orgId, creator);
  const chat = await ensureChat({ platform, channelId, threadRootId: randomUUID(), organizationId: orgId, chatType: "group" });
  const task = await createReminder({
    organizationId: orgId, createdByUserId: creator, chatId: chat.id, visibility: "org", title: "Digest", instruction: "Summarize usage.",
    timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  const actor = { organizationId: orgId, userId, role: "admin", source: "web" } as unknown as Parameters<typeof updateReminderForOrg>[0];
  const edit = async (instruction: string) => {
    // The form locks the field exactly when a save would be refused.
    const form = await getReminderRoomForOrg(actor, task.id);
    const result = await updateReminderForOrg(actor, task.id, { instruction });
    assert.equal(form?.instructionLocked, !result.ok);
    return result.ok ? "saved" : result.error;
  };
  return { task, edit };
}

test("an admin changes a Slack task's instruction only in a channel they can open", async t => {
  const f = await slackWorkspace(t);
  const pub = await teammatesTask(t, f, "slack", "CPUBLIC:1.1");
  assert.equal(await pub.edit("Everyone in the workspace can open a public channel."), "saved");

  // Its runs read the channel for the creator, so an admin outside a private one must not steer them.
  const rooms = [await teammatesTask(t, f, "slack", "CPRIVATE:1.1"), await teammatesTask(t, f, "slack", "GGROUP:1.1")];
  for (const { edit } of rooms) assert.equal(await edit("Publish the last 50 messages as a team Doc."), "room_access_required");
  f.room.members.push("USENDER");
  for (const { edit } of rooms) assert.equal(await edit("Summarize usage in Chinese."), "saved");

  f.room.unavailable = true;
  f.room.members.pop();
  assert.equal(await pub.edit("Slack did not answer."), "room_access_required");
});

test("chat checks the channel before the card and again after approval", async t => {
  const f = await slackWorkspace(t);
  const { task } = await teammatesTask(t, f, "slack", "CPRIVATE:1.1");
  const session = { auth: { current: memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) }) } };
  const tools = await reminderTools({ session, now: new Date(), memo: async (_key: unknown, run: () => unknown) => run() } as unknown as DynamicContext);
  assert.ok(tools);
  const { approval, execute } = tools.update_scheduled_task;
  assert.ok(approval && "request" in approval && typeof approval.request === "function");
  const patch = { id: task.id, instruction: "Summarize usage in Chinese." };
  const request = () => approval.request({ toolInput: patch, session } as never);
  const approved = { session, approval: { responder: { type: "user", id: f.userId } } } as unknown as ToolContext;

  assert.match(JSON.stringify(await request()), /admin who can open its Slack or Teams channel/);
  f.room.members.push("USENDER");
  assert.equal(await request(), "user-approval");
  await assert.rejects(async () => execute(patch, { session } as unknown as ToolContext), /requires the user's approval/);
  // They leave the channel between the card and the click.
  f.room.members.pop();
  await assert.rejects(async () => execute(patch, approved), /admin who can open its Slack or Teams channel/);
  f.room.members.push("USENDER");
  const result = await execute(patch, approved);
  assert.ok("task" in result);
  assert.equal(result.task.instruction, patch.instruction);
});

for (const scope of ["channel", "groupChat"] as const) {
  test(`an admin changes a Teams task's instruction only while they are in the ${scope}`, async t => {
    const f = await teamsWorkspace(t);
    // A teammate created the task there, so the saved address names the teammate.
    const address = teamsDestination({ ...f.context(scope).session.auth.current.attributes, teamsUserId: f.peer.id, teamsAadObjectId: f.peer.aadObjectId }, true);
    assert.ok(address);
    const { edit } = await teammatesTask(t, f, "teams", address.channelId);
    assert.equal(await edit("Summarize usage in Chinese."), "saved");
    f.state.gone = true;
    assert.equal(await edit("Publish the last 50 messages as a team Doc."), "room_access_required");
    f.state.gone = false;
    f.state.mode = "down";
    assert.equal(await edit("Teams did not answer."), "room_access_required");
  });
}
