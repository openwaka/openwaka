import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { changeGoal, createReminder, db, setGoalPeople, startGoal, tables, webConversationThreadId, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { emptySessionView, foldEvents } from "eve/events";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { savePersonalContext } from "../../lib/api/personal-context";
import { linkJobTask, startJob } from "../../lib/jobs";
import jobTask from "../instructions/job-task";
import proactive from "../instructions/proactive";
import relayNote from "../instructions/slack-relay";
import noReply from "../tools/no_reply";
import { installSample } from "./plugin-skills-fixture";
import { placeholderEmail } from "./slack-member";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { rememberProactivePost, rememberSlackRelay } from "./slack-proactive-cache";
import { slackWorkspace } from "./slack-room-fixture";
import { selectTaskTools } from "./task-rollout";
import { webGoalRoom } from "./web-conversation";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
process.env.WAKA_FLAG_SLACK_GOALS = "1";
process.env.WAKA_FLAG_NATIVE_CLIENT = "1";
after(() => db.$client.end());

type Definition = { description?: string; inputSchema?: object; content?: string; role?: string };

/** Everything the provider reads ahead of the conversation, so everything that has to stay the same to keep its cache. */
function promptPrefix(ctx: object, view = emptySessionView()): Promise<Record<string, unknown>> {
  return contextStorage.run(new ContextContainer(), () => readPrefix({ ...ctx, view }));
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
      // A file offers one definition under its own name, or several.
      const offered = typeof value.description === "string" ? { [file.slice(0, -3)]: value } : value;
      for (const [name, item] of Object.entries(offered as Record<string, Definition>)) {
        const schema = item.inputSchema;
        prefix[`${file}:${name}`] = [item.description, item.content, schema && "_zod" in schema ? z.toJSONSchema(schema as z.ZodType, { unrepresentable: "any", io: "input" }) : schema];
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
  await db.update(tables.organization).set({ cloudBrowserEnabled: true }).where(eq(tables.organization.id, f.orgId));
  return f;
}

test("a shared room keeps the same system prompt and tools when another member speaks", async t => {
  const userId = randomUUID();
  const email = userId + "@example.test";
  const f = await workspace(t, { UOTHER: email });
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = f.orgId;
  await installSample(workspaceBlobStore().objects(), f.orgId, "store");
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
      assert.ok(before["team.ts:store--count"]);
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
      assert.ok(before["workspace_settings.ts:workspace_settings"] && before["docs.ts:manage_doc"] && before["integrations.ts:integration_manage"]);
      assert.deepEqual(await promptPrefix(second), before, `${who} in ${channel}`);
    }
  }
  await check("an admin with an account");
  await db.update(tables.user).set({ email: placeholderEmail((f.makeContext("CPUBLIC").session.auth.current.attributes as Record<string, string>).slackTeamId!, "UOTHER"), emailVerified: false }).where(eq(tables.user.id, userId));
  await check("a member who only uses Slack");
});

test("a conversation keeps the same system prompt and tools with or without a mention, and after a settings edit", async t => {
  const f = await workspace(t);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = f.orgId;
  await installSample(workspaceBlobStore().objects(), f.orgId, "store");
  const first = f.makeContext("CROOM");
  const before = await promptPrefix(first);
  assert.ok(before["team.ts:store--ship"]);
  const { current } = first.session.auth;
  const actor = { app: "slack" as const, organizationId: f.orgId, userId: f.userId, memberId: f.memberId,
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
  assert.ok(chat["answer_slack_dm.ts:answer_slack_dm"]);
  await rememberSlackRelay(connection!.id, "USENDER", randomUUID(), {
    orgId: f.orgId, dmTs: "1.2", question: "Does Friday work?", locale: "en", recipientName: "Member",
    asker: { memberId: f.memberId, slackUserId: "UOTHER", name: "Alex" }, origin: { channelId: "CROOM", threadTs: "1.1" },
  });
  assert.match(JSON.stringify(await dynamicEvaluate(relayNote)(dm)), /Does Friday work/);
  assert.deepEqual(await promptPrefix(dm), chat);
});

test("private web goal prompt returns unchanged, shared speakers have the same tools and no private delivery shortcuts", async t => {
  const f = await workspace(t);
  const userId = await makeTestUser();
  await makeTestMember(f.orgId, userId);
  t.after(() => dropTestUsers([userId]));
  const memberId = `m-${f.orgId}-${userId}`;
  const threadId = webConversationThreadId(f.memberId, "goal-" + randomUUID());
  const actor = { app: "web" as const, organizationId: f.orgId, userId: f.userId, memberId: f.memberId, threadId };
  const row = await startGoal(actor, { title: "Orders", instruction: "Count orders", plan: ["Count"], capMicros: BigInt(1000) });
  const first = f.makeContext("CROOM");
  const initiator = memberAuth("waka-web", f, { webThreadId: threadId });
  async function prefix(identity: typeof f | { orgId: string; userId: string; memberId: string }, unified = false) {
    const room = await webGoalRoom(identity, threadId);
    const current = memberAuth("waka-web", identity, { webThreadId: threadId,
      ...(room && { webAudience: room.audience, webGoalOwner: room.owner }), ...(room?.participant && { webParticipant: "true" }) });
    const ctx = { ...first, session: { ...first.session, auth: { current, initiator } }, channel: { metadata: { threadId } } };
    if (!unified) return promptPrefix(ctx);
    return contextStorage.run(new ContextContainer(), async () => {
      await selectTaskTools(ctx.turn.id, ctx.session.auth);
      return readPrefix({ ...ctx, view: emptySessionView() });
    }) as Promise<Record<string, unknown>>;
  }
  const original = await prefix(f);
  await setGoalPeople(actor, row.id, [memberId]);
  const owner = await prefix(f);
  const colleague = await prefix({ orgId: f.orgId, userId, memberId });
  assert.deepEqual(Object.keys(colleague), Object.keys(owner));
  assert.deepEqual(colleague, owner);
  for (const key of ["slack_channels.ts:list_slack_channels", "slack_channel_history.ts:read_slack_channel_history",
    "slack_channel_history.ts:read_slack_channel_file", "slack_post.ts:post_to_slack_channel"]) {
    assert.ok(original[key], key);
    assert.deepEqual(owner[key], original[key], key);
  }
  assert.ok(owner["goal.ts:goal"] && owner["docs.ts:read_doc"] && owner["docs.ts:publish_doc"]);
  // What the owner wrote to Waka in other chat apps stays out of a conversation that colleagues read.
  assert.ok(original["other_chats.ts:read_other_chat"] && !owner["other_chats.ts:read_other_chat"]);
  assert.deepEqual(Object.keys(owner).filter(key => /:delete_doc|:manage_doc|:publish_site|:use_browser|:schedule_task|:list_scheduled_tasks|:create_event_trigger|:list_app_triggers|:connector_manage_account/.test(key)), []);
  process.env.WAKA_FLAG_UNIFIED_GOALS = f.orgId;
  const combined = await prefix(f, true);
  assert.ok(combined["tasks.ts:tasks"] && combined["tasks.ts:goal"]);
  assert.deepEqual(await prefix({ orgId: f.orgId, userId, memberId }, true), combined);
  await setGoalPeople(actor, row.id, []);
  assert.deepEqual(await prefix(f), original);
});

test("a scheduled run keeps the same system prompt and tools after it reports a problem and cancels its task", async t => {
  const f = await workspace(t);
  const { ctx, task } = await scheduledToolsContext(f, "web", "personal");
  const turn = { id: "turn" }, run = { ...ctx, turn };
  const before = await promptPrefix(run);
  for (const name of ["no_reply.ts:no_reply", "report_problem.ts:report_problem", "reminders.ts:cancel_scheduled_task"]) assert.ok(before[name], name);
  const at = new Date().toISOString();
  const reported = foldEvents(emptySessionView(), ([
    { type: "call.requested", data: { callId: "1", capability: { kind: "tool", name: "report_problem" }, owner: { turnId: turn.id }, input: { outcome: "partial" } } },
    { type: "call.settled", data: { callId: "1", outcome: "completed" } },
  ] as const).map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at, endOfLine: true } })));
  assert.deepEqual(await promptPrefix(run, reported), before);
  await db.update(tables.reminder).set({ status: "cancelled", nextRunAt: null }).where(eq(tables.reminder.id, task.id));
  assert.deepEqual(await promptPrefix(run, reported), before);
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

test("the web introduction has the same system prompt and tools as the first message, but its tools refuse to run", async t => {
  const f = await workspace(t);
  const turn = (attributes: Record<string, string> = {}) => {
    const context = f.makeContext("");
    const auth = memberAuth("waka-web", { orgId: f.orgId, userId: f.userId, memberId: f.memberId }, { webThreadId: webThreadId(f.memberId), ...attributes });
    return { ...context, channel: { metadata: {} }, session: { ...context.session, auth: { current: auth, initiator: auth } } };
  };
  const introduction = turn({ webIntroduction: "true" });
  const first = await promptPrefix(turn());
  assert.ok(first["user_settings.ts:user_settings"] && first["usage_balance.ts:usage_balance"] && first["sites.ts:publish_site"]);
  assert.deepEqual(await promptPrefix(introduction), first);
  const docId = randomUUID();
  for (const [file, name, input] of [
    ["user_settings", "user_settings", { action: "get" }],
    ["user_settings", "user_settings", { action: "update", name: "Changed" }],
    ["user_settings", "user_settings", { action: "remember_context", preference: "Prefer bullets." }],
    ["user_settings", "user_settings", { action: "remove_signed_in_website", website: "example.com" }],
    ["user_settings", "user_settings", { action: "change_conversation", conversation: { archived: true } }],
    ["usage_balance", "usage_balance", {}],
    ["sites", "publish_site", { path: "site", title: "Portal" }],
    ["sites", "site_preview", { action: "discard", docId }],
    ["sites", "site_data", { action: "query", docId, statement: "select 1" }],
    ["sites", "site_domain", { action: "list", docId }],
  ] as const) {
    const tools = await contextStorage.run(new ContextContainer(), async () =>
      dynamicEvaluate((await import(`../tools/${file}.ts`)).default)({ ...introduction, view: emptySessionView() }));
    await assert.rejects(tools[name].execute(input, introduction), /verified (interactive )?internal chat/, `${name} ${JSON.stringify(input)}`);
  }
});
