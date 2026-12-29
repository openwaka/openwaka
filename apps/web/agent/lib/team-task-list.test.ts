import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createReminder, db, ensureChat, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import type { DynamicContext, ToolContext } from "eve/tools";

import { reminderTools } from "../tools/reminders";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

type Listed = { tasks: Record<string, unknown>[]; total?: number; more?: string; note?: string };

test("a member can list every team task from another chat, and a shared room never shows what is private", async t => {
  const f = await slackWorkspace(t);
  const peer = await makeTestUser();
  t.after(() => dropTestUsers([peer]));
  await makeTestMember(f.orgId, peer);
  const slackTeamId = f.makeContext("CROOM").channel.metadata.teamId;
  const secret = await ensureChat({ organizationId: f.orgId, platform: "slack", channelId: "CPRIVATE:1.1", threadRootId: slackTeamId, chatType: "group" });
  const add = (title: string, visibility: "org" | "personal", createdByUserId = peer) => createReminder({
    organizationId: f.orgId, createdByUserId, visibility, title, instruction: `Post ${title} to #secret-deal`, chatId: secret.id,
    timeZone: "UTC", schedule: { kind: "weekly", weekdays: [1], minuteOfDay: 720 },
  });
  await add("Team digest", "org");
  await add("Peer's private reminder", "personal");
  await add("My private reminder", "personal", f.userId);

  const web = f.makeContext("CROOM");
  web.session.auth.current = web.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  const list = async (ctx: typeof web, input: Record<string, unknown>) => {
    const tools = await reminderTools(ctx as unknown as DynamicContext);
    return await tools!.list_scheduled_tasks.execute(input as never, ctx as unknown as ToolContext) as Listed;
  };
  const titles = ({ tasks }: Listed) => tasks.map(task => task.title).sort();
  assert.deepEqual(titles(await list(web, {})), ["My private reminder"], "the default stays the same");
  const direct = await list(web, { allTeam: true });
  assert.deepEqual([titles(direct), direct.total, direct.more, direct.note], [["Team digest"], 1, undefined, undefined]);
  assert.match(String(direct.tasks[0].instruction), /secret-deal/, "as on the page");

  const room = f.makeContext("CROOM");
  assert.deepEqual(titles(await list(room, {})), []);
  const shared = await list(room, { allTeam: true });
  assert.deepEqual([titles(shared), shared.total, shared.more, shared.note], [["Team digest"], 1, undefined, undefined]);
  assert.ok(shared.tasks[0].id);
  assert.match(String(shared.tasks[0].instruction), /secret-deal/, "verified internal channels match the Automations page for team tasks");
  assert.doesNotMatch(JSON.stringify(shared), /private/i, "personal tasks never appear in a shared room");

  for (let i = 0; i < 30; i++) await add(`Task ${i}`, "org");
  const many = await list(web, { allTeam: true });
  assert.deepEqual([many.tasks.length, many.total], [30, 31]);
  assert.match(many.more!, /Automations page/);

  // Outside a verified internal chat the field does not exist, and the tool refuses it.
  const run = await scheduledToolsContext(f, "DDM:123.456", "personal");
  assert.equal((await reminderTools(run.ctx as unknown as DynamicContext) as Record<string, unknown> | null)?.list_scheduled_tasks, undefined);
  const delegated = { ...web, session: { ...web.session, parent: { id: "parent" } } };
  await assert.rejects(list(delegated as typeof web, { allTeam: true }), /Invalid tool arguments/);
  const tools = await reminderTools(room as unknown as DynamicContext);
  f.room.external = true;
  await assert.rejects(async () => tools!.list_scheduled_tasks.execute({ allTeam: true } as never, room as unknown as ToolContext), /verified internal chat/);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  assert.equal(await reminderTools(f.makeContext("CROOM") as unknown as DynamicContext), null, "external room");
});
