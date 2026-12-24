import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeGoal, createReminder, db, startGoal, tables, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { savePersonalContext } from "../../lib/api/personal-context";
import { linkJobTask, startJob } from "../../lib/jobs";
import jobTask from "../instructions/job-task";
import proactive from "../instructions/proactive";
import noReply from "../tools/no_reply";
import { placeholderEmail } from "./slack-member";
import { rememberProactivePost } from "./slack-proactive-cache";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
process.env.WAKA_FLAG_SLACK_GOALS = "1";
after(() => db.$client.end());

type Definition = { description?: string; inputSchema?: z.ZodType; content?: string; role?: string };

/** Everything the provider reads ahead of the conversation, so everything that has to stay the same to keep its cache. */
function promptPrefix(ctx: object): Promise<Record<string, unknown>> {
  return contextStorage.run(new ContextContainer(), () => readPrefix({ ...ctx, view: snapshotOf(emptySessionView()) }));
}

async function readPrefix(ctx: object) {
  const prefix: Record<string, unknown> = {};
  for (const folder of ["instructions", "tools", "skills"]) {
    for (const file of readdirSync(new URL(`../${folder}/`, import.meta.url)).filter(name => /(?<!\.test)\.ts$/.test(name))) {
      const evaluate = dynamicEvaluate((await import(`../${folder}/${file}`)).default);
      const value = evaluate && await evaluate(ctx);
      if (!value) continue;
      if (folder === "instructions") {
        if (value.role !== "user") prefix[file] = value.content;
        continue;
      }
      for (const [name, item] of Object.entries(value as Record<string, Definition>)) {
        prefix[`${file}:${name}`] = [item.description, item.content, item.inputSchema && z.toJSONSchema(item.inputSchema, { unrepresentable: "any", io: "input" })];
      }
    }
  }
  return prefix;
}

async function workspace(t: TestContext, profiles?: Record<string, string>) {
  // save_attachment imports the WhatsApp channel. Chat SDK exposes only its import condition under tsx.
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
  t.after(() => hook.deregister());
  const f = await slackWorkspace(t, profiles);
  Object.assign(process.env, {
    WAKA_SITES_ORGS: f.orgId, WAKA_SITES_NEON_ORG_ID: "org", WAKA_SITES_NEON_API_KEY: "fake",
    WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team",
    WAKA_FLAG_CLOUD_BROWSER: f.orgId, AISA_API_KEY: "fixture", OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture", OOMOL_PROJECT_ID: "fixture",
  });
  return f;
}

test("a shared room keeps the same system prompt and tools when another member speaks", async t => {
  const userId = randomUUID();
  const email = userId + "@example.test";
  const f = await workspace(t, { UOTHER: email });
  await db.insert(tables.user).values({ id: userId, name: "Peer", email, emailVerified: true, locale: "zh", timeZone: "Asia/Shanghai" });
  await makeTestMember(f.orgId, userId);
  t.after(() => dropTestUsers([userId]));
  const memberId = `m-${f.orgId}-${userId}`;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, memberId));
  await savePersonalContext({ organizationId: f.orgId, userId }, workspaceBlobStore(), { instructions: "Prefer bullets.", revision: null });
  async function check(who: string) {
    for (const channel of ["CPUBLIC", "CPRIVATE", "GROOM"]) {
      const first = f.makeContext(channel);
      const second = f.makeContext(channel);
      second.session.id = first.session.id;
      second.session.auth.initiator = first.session.auth.current;
      second.session.auth.current = memberAuth("waka-slack", { orgId: f.orgId, userId, memberId },
        { ...first.session.auth.current.attributes, slackUserId: "UOTHER" });
      const before = await promptPrefix(first);
      assert.ok(before["slack_search.ts:search_slack"]);
      for (const action of ["create", "read", "edit"]) assert.ok(before[`slack_canvas.ts:${action}_slack_canvas`]);
      assert.ok(before["slack_form.ts:send_slack_form"]);
      assert.ok(before["slack_chart.ts:send_slack_chart"]);
      for (const action of ["create", "read", "edit"]) assert.ok(before[`slack_list.ts:${action}_slack_list`]);
      assert.ok(before["sites.ts:publish_site"] && before["sites.ts:site_data"]);
      assert.ok(before["reminders.ts"] && before["user_settings.ts:user_settings"]);
      for (const name of ["set_slack_channel_topic", "remove_from_slack_channel", "archive_slack_channel", "leave_slack_channel", "check_teammate_availability"]) {
        assert.ok(before["slack_channel_manage.ts:" + name], name);
      }
      assert.ok(before["slack_channel_settings.ts:slack_channel_settings"] && before["slack_channel_settings.ts:update_slack_channel_settings"]);
      assert.ok(before["workspace_settings.ts:workspace_settings"] && before["docs.ts:manage_doc"] && before["connectors.ts:connector_manage_account"]);
      assert.deepEqual(await promptPrefix(second), before, `${who} in ${channel}`);
    }
  }
  await check("an admin with an account");
  await db.update(tables.user).set({ email: placeholderEmail((f.makeContext("CPUBLIC").session.auth.current.attributes as Record<string, string>).slackTeamId!, "UOTHER"), emailVerified: false }).where(eq(tables.user.id, userId));
  await check("a member who only uses Slack");
});

test("a conversation keeps the same system prompt and tools with or without a mention, and after a settings edit", async t => {
  const f = await workspace(t);
  const first = f.makeContext("CROOM");
  const before = await promptPrefix(first);
  const { current } = first.session.auth;
  const actor = { organizationId: f.orgId, userId: f.userId, memberId: f.memberId,
    teamId: first.channel.metadata.teamId, threadId: "CROOM:123.456" };
  assert.ok(before["goal.ts:goal"]);
  const row = await startGoal(actor, { title: "Orders", instruction: "Check confirmations", plan: ["Check"], capMicros: BigInt(1000) });
  await changeGoal(actor, row.id, { action: "update", plan: [{ step: "Check", done: true }], progress: "Two confirmed" });
  assert.deepEqual(await promptPrefix(first), before);
  await changeGoal(actor, row.id, { action: "pause" });
  assert.deepEqual(await promptPrefix(first), before);
  for (const follow of [false, true]) {
    first.session.auth.current = { ...current, attributes: { ...current.attributes, ...(follow && { slackFollow: "true" }) } };
    const tool = dynamicEvaluate(noReply)(first);
    assert.deepEqual(await promptPrefix(first), before);
    // A mention needs an answer, so silence is refused there.
    const silent = async () => tool.execute({}, first);
    await (follow ? silent() : assert.rejects(silent, /addressed to you/));
  }
  first.session.auth.current = current;
  await db.update(tables.organization).set({ personality: "warm", workspaceInstructions: "Keep it short." }).where(eq(tables.organization.id, f.orgId));
  assert.deepEqual(await promptPrefix(first), before);
  const dm = f.makeContext("DDM");
  const chat = await promptPrefix(dm);
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } });
  await rememberProactivePost(connection!.id, "DDM", "1.1", { kind: "heartbeat", text: "Two deals went quiet." });
  assert.match(JSON.stringify(await dynamicEvaluate(proactive)(dm)), /Two deals went quiet/);
  assert.deepEqual(await promptPrefix(dm), chat);
});

test("a member's web conversations have the same system prompt and tools, whatever happens to a job's task", async t => {
  const f = await workspace(t);
  const identity = { orgId: f.orgId, userId: f.userId, memberId: f.memberId };
  const conversation = (jobId?: string) => {
    const context = f.makeContext("");
    const auth = memberAuth("waka-web", identity, { webThreadId: webThreadId(f.memberId, jobId) });
    return { ...context, channel: { metadata: {} }, session: { ...context.session, auth: { current: auth, initiator: auth } } };
  };
  const own = await promptPrefix(conversation());
  assert.ok(own["reminders.ts"] && own["reminders.ts:schedule_task"]);
  const job = "a1b2c3d4e5f6a7b8c9d0e1f2";
  await startJob(f.memberId, job, { title: "Stock", service: null, taskId: null });
  assert.deepEqual(await promptPrefix(conversation(job)), own);
  const task = await createReminder({ organizationId: f.orgId, createdByUserId: f.userId, chatId: null, title: "Stock", instruction: "Check stock.",
    visibility: "personal", timeZone: "UTC", schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] } });
  await linkJobTask(webThreadId(f.memberId, job), task.id);
  assert.match(JSON.stringify(await dynamicEvaluate(jobTask)(conversation(job))), /Check stock/);
  assert.deepEqual(await promptPrefix(conversation(job)), own);
  await db.update(tables.reminder).set({ status: "cancelled" }).where(eq(tables.reminder.id, task.id));
  assert.deepEqual(await promptPrefix(conversation(job)), own);
});
