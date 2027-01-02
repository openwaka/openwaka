import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { after, test } from "node:test";
import { createEventTrigger, db, LocalDirBlobStore, publishDoc, readDoc, readDocPdf, startGoal, tables, updateDoc, webConversationThreadId, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { emptySessionView, foldEvents } from "eve/events";
import type { ToolContext } from "eve/tools";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { uploadDocPdf } from "../channels/slack";
import { mcpForTurn } from "../integrations/turn-fixture";
import docs, { exportDocPdfTool, publishDocTool } from "../tools/docs";
import teamMembers from "../tools/team_members";
import teamSkills from "../skills/team";
import managedSkills from "../skills/managed";
import { receiveSlackMessage } from "./event-dispatch";
import { dispatchDueReminders } from "./scheduled-run";
import { memoryGrant } from "./memory-scope";
import { sandboxSpace, SCRATCH_WORKSPACE, workspaceDirectory } from "./workspace";
import { rememberSlackDocOwner } from "./slack-doc-owner";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { markExternalSlackTurn } from "./slack-external-review";
import { selectTaskTools } from "./task-rollout";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate, isDynamicSentinel } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
process.env.WAKA_FLAG_SLACK_GOALS = "1";
after(() => db.$client.end());

type Context = Awaited<ReturnType<typeof scheduledToolsContext>>["ctx"];
const origin = "https://example.test";

test("team tasks publish as the team, read drafts, export a specific version and report creation once", async t => {
  const f = await slackWorkspace(t);
  const { ctx } = await scheduledToolsContext(f, "web");
  const tools = await dynamicEvaluate(docs)(ctx);
  assert.deepEqual(Object.keys(tools).sort(), ["export_doc_pdf", "list_docs", "publish_doc", "read_doc"]);
  const events = captureProductEvents(t);
  const created = await tools.publish_doc.execute({ title: "Sales", markdown: "First" }, ctx);
  assert.equal(created.visibility, "team");
  const event = await events.next();
  assert.equal(event.event, "waka_artifact_created");
  assert.equal(event.distinct_id, "org:" + f.orgId);
  assert.doesNotMatch(JSON.stringify(event), /Sales|First/);
  const { docId } = created;
  const list = await tools.list_docs.execute({}, ctx);
  assert.deepEqual(list.items.map((item: { docId: string }) => item.docId), [docId]);
  const writeFiles = t.mock.fn();
  const draft = await tools.read_doc.execute({ docId }, { ...ctx, getSandbox: async () => ({ writeFiles }) });
  assert.equal(draft.canManage, true);
  assert.equal(Buffer.from(writeFiles.mock.calls[0].arguments[0].files[0].content).toString(), "First");
  const input = { docId, expectedVersion: 1, markdown: "Second" };
  assert.equal(await tools.publish_doc.approval.request({ toolInput: input, session: ctx.session }), "not-applicable");
  assert.equal((await tools.publish_doc.execute(input, ctx)).version, 2);
  const found = await readDoc({ docId, userId: f.userId });
  assert.equal(found.doc.createdByUserId, null);
  assert.equal(found.version.createdByUserId, null);
  const pdf = exportDocPdfTool(() => new LocalDirBlobStore(f.directory), input => readDocPdf(input, async () => Buffer.from("PDF")), origin);
  const exportPdf = async () => pdf.execute({ doc: docId, version: 1 }, ctx as unknown as ToolContext);
  const file = await exportPdf();
  assert.ok("url" in file);
  assert.equal(new URL(file.url).search, "?version=1");
  const attrs = ctx.session.auth.current.attributes;
  Object.assign(attrs, { webRecipientUserId: randomUUID() });
  await assert.rejects(exportPdf(), /recipient/);
  Object.assign(attrs, { webRecipientUserId: f.userId });
  Object.assign(ctx.channel.metadata, { threadId: "another" });
  await assert.rejects(exportPdf(), /recipient/);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await updateDoc({ organizationId: f.orgId, userId: f.userId }, docId, { visibility: "public" });
  const publicEdit = { ...input, expectedVersion: 2 };
  assert.equal((await tools.publish_doc.approval.request({ toolInput: publicEdit, session: ctx.session })).type, "denied");
  await assert.rejects(tools.publish_doc.execute(publicEdit, { ...ctx, approval: {} }), /public|creator/);
  await events.none();
});

for (const visibility of ["personal", "org"] as const) test(visibility + " tasks cannot update public Docs even with a stale approval", async t => {
  const f = await slackWorkspace(t);
  const { ctx } = await scheduledToolsContext(f, "web", visibility);
  const actor = { organizationId: f.orgId, userId: f.userId };
  const blobs = new MemoryBlobStore();
  const { doc } = await publishDoc({ actor, blobs, title: "Report", source: Buffer.from("Draft"), bytes: Buffer.from("<html>Draft</html>"), assets: [] });
  const { publish_doc: publish } = await dynamicEvaluate(docs)(ctx);
  const input = { docId: doc.id, expectedVersion: 1, markdown: "Changed", attachments: [] };
  const request = () => publish.approval.request({ session: ctx.session, toolInput: input });
  assert.equal(await request(), "not-applicable");
  await updateDoc(actor, doc.id, { visibility: "public" });
  assert.equal((await request()).type, "denied");
  await assert.rejects(publish.execute(input, { ...ctx, approval: {} }), /public|creator/);
  assert.equal((await readDoc({ ...actor, docId: doc.id })).currentVersion, 1);
});

test("team task edits require current creator or admin rights, including during upload", async t => {
  const f = await slackWorkspace(t);
  const { ctx, task } = await scheduledToolsContext(f, "web");
  const other = await makeTestUser();
  await makeTestMember(f.orgId, other);
  t.after(() => dropTestUsers([other]));
  const blobs = new MemoryBlobStore();
  const create = async (userId: string) => (await publishDoc({
    actor: { organizationId: f.orgId, userId }, blobs, title: "Report", source: Buffer.from("Draft"),
    bytes: Buffer.from("<html>Draft</html>"), assets: [],
  })).doc.id;
  const own = await create(f.userId);
  const peer = await create(other);
  const publish = publishDocTool(() => blobs, origin);
  const edit = (docId: string, expectedVersion = 1) => {
    const input = { docId, expectedVersion, markdown: "Updated " + expectedVersion };
    const approval = publish.approval;
    assert.ok(approval && typeof approval === "object" && typeof approval.request === "function");
    return {
      request: () => approval.request({ session: ctx.session, toolInput: input } as never),
      execute: async () => publish.execute(input, ctx as unknown as ToolContext),
    };
  };
  const denied = async (docId: string, version = 1) => {
    const action = edit(docId, version);
    assert.match(JSON.stringify(await action.request()), /denied/);
    await assert.rejects(action.execute(), /creator|member|unavailable/);
  };
  assert.equal(await edit(own).request(), "not-applicable");
  await edit(own).execute();
  await denied(peer);
  const unrelated = await scheduledToolsContext(f, "web");
  await db.update(tables.reminder).set({ createdByUserId: other }).where(eq(tables.reminder.id, unrelated.task.id));
  Object.assign(ctx.session.auth.current.attributes, { scheduledReminderId: unrelated.task.id });
  await denied(peer);
  Object.assign(ctx.session.auth.current.attributes, { scheduledReminderId: task.id });
  const role = (role: string) => db.update(tables.member).set({ role }).where(eq(tables.member.id, f.memberId));
  await role("admin");
  assert.equal(await edit(peer).request(), "not-applicable");
  await edit(peer).execute();
  const result = await readDoc({ docId: peer, userId: other });
  assert.equal(result.doc.createdByUserId, other);
  assert.equal(result.version.createdByUserId, f.userId);
  assert.equal(result.currentVersion, 2);
  const store = blobs.objects();
  const put = store.put.bind(store);
  let revoke: () => PromiseLike<unknown> = () => role("member");
  t.mock.method(store, "put", async (...args: Parameters<typeof put>) => {
    await put(...args);
    if (args[0].endsWith("source.md")) await revoke();
  });
  await assert.rejects(edit(peer, 2).execute(), /creator/);
  assert.equal((await readDoc({ docId: peer, userId: other })).currentVersion, 2);
  revoke = () => db.update(tables.reminder).set({ visibility: "personal" }).where(eq(tables.reminder.id, task.id));
  await assert.rejects(edit(own, 2).execute(), /creator/);
  await db.update(tables.reminder).set({ visibility: "org" }).where(eq(tables.reminder.id, task.id));
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await denied(own, 2);
});

test("Slack team runs check the live audience for Docs, PDF delivery and the directory", async t => {
  const f = await slackWorkspace(t);
  const { ctx } = await scheduledToolsContext(f, "CROOM:123.456");
  const { list_team_members: directory } = await dynamicEvaluate(teamMembers)(ctx);
  assert.equal((await directory.execute({}, ctx)).members[0].name, "Member");
  const tools = await dynamicEvaluate(docs)(ctx);
  const { docId } = await tools.publish_doc.execute({ title: "Digest", markdown: "Sales" }, ctx);
  const pdf = exportDocPdfTool(() => new LocalDirBlobStore(f.directory), input => readDocPdf(input, async () => Buffer.from("PDF")), origin);
  const output = await pdf.execute({ doc: docId }, ctx as unknown as ToolContext);
  assert.ok("url" in output);
  const settled = { type: "call.settled", data: { callId: "export", outcome: "completed", output } } as const;
  const view = foldEvents(emptySessionView(), [{
    type: "call.requested", data: { callId: "export", capability: { kind: "tool", name: "export_doc_pdf" }, owner: { turnId: "turn" } },
  } as const, settled].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));
  const uploadFiles = t.mock.fn();
  const deliver = (session = ctx.session) => uploadDocPdf(settled, {
    view, session, channel: { state: { installationTeamId: ctx.channel.metadata.teamId }, slack: { ...ctx.channel.metadata, uploadFiles } },
  } as unknown as Parameters<typeof uploadDocPdf>[1], async () => {});
  await deliver();
  assert.equal(uploadFiles.mock.callCount(), 1);
  // A pre-existing export may settle after the rules have changed.
  const { ctx: unowned } = await scheduledToolsContext(f, "CROOM:123.456", "org", true);
  await deliver(unowned.session);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const slackTeamId = ctx.channel.metadata.teamId;
  const visitor = memberAuth("waka-slack", { orgId: f.orgId, userId: null, memberId: null }, {
    slackExternalSender: "true", slackTeamId, slackThreadId: "CROOM:123.456", slackUserId: "UVISITOR",
  });
  f.room.external = true;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId, slackChannelId: "CROOM",
    allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  await deliver({ ...ctx.session, auth: { current: visitor, initiator: visitor } });
  assert.equal(uploadFiles.mock.callCount(), 1);
  f.room.external = false;
  for (const flag of ["external", "guest", "unavailable"] as const) {
    f.room[flag] = true;
    ctx.turn.id = randomUUID();
    assert.equal(await dynamicEvaluate(docs)(ctx), null);
    assert.equal(await dynamicEvaluate(teamMembers)(ctx), null);
    await assert.rejects(directory.execute({}, ctx), /verified/);
    await assert.rejects(tools.list_docs.execute({}, ctx));
    await assert.rejects(tools.publish_doc.execute({ title: "Blocked", markdown: "Body" }, ctx));
    await deliver();
    f.room[flag] = false;
  }
  assert.equal(uploadFiles.mock.callCount(), 1);
  ctx.turn.id = randomUUID();
  await markExternalSlackTurn(f.orgId, ctx.session.id, ctx.turn.id, f.userId);
  assert.equal(await dynamicEvaluate(docs)(ctx), null);
  await assert.rejects(tools.list_docs.execute({}, ctx), /unavailable/);
  await deliver();
  assert.equal(uploadFiles.mock.callCount(), 1);
});

test("Slack installation tasks without an identified creator only create, even after the room changes", async t => {
  const f = await slackWorkspace(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  f.room.external = true;
  const member = f.makeContext("CROOM");
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: member.channel.metadata.teamId, slackChannelId: "CROOM",
    allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  const tools = await dynamicEvaluate(docs)(member);
  assert.deepEqual(Object.keys(tools).sort(), ["export_doc_pdf", "list_docs", "publish_doc", "read_doc"]);
  const { docId } = await tools.publish_doc.execute({ title: "Agenda", markdown: "Updates" }, member);
  const { ctx } = await scheduledToolsContext(f, "CROOM:123.456", "org", true);
  assert.ok(!("scheduledRecipientMemberId" in ctx.session.auth.current.attributes));
  for (const external of [true, false]) {
    f.room.external = external;
    ctx.turn.id = randomUUID();
    assert.equal(await dynamicEvaluate(teamSkills)(ctx), null);
    const official = await dynamicEvaluate(managedSkills)(ctx);
    assert.ok(official.docx);
    assert.equal(official["brand-kit"], undefined);
    assert.deepEqual(Object.keys(await dynamicEvaluate(docs)(ctx)).sort(), ["export_doc_pdf", "publish_doc", "read_doc"]);
    const denied = /not_found/;
    await assert.rejects(tools.list_docs.execute({}, ctx), denied);
    await assert.rejects(tools.read_doc.execute({ docId }, ctx), denied);
    const created = await tools.publish_doc.execute({ title: "New", markdown: "Updates" }, ctx);
    await assert.rejects(tools.read_doc.execute({ docId: created.docId }, ctx), denied);
    await assert.rejects(tools.read_doc.execute({ docId: created.url }, ctx), denied);
    await assert.rejects(tools.export_doc_pdf.execute({ doc: docId }, ctx), denied);
  }
});

test("a Slack task retains only its external creator's Doc access in that channel until edited", async t => {
  const f = await slackWorkspace(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  f.room.members.push("USENDER");
  f.room.external = true;
  const visitor = f.makeContext("CROOM");
  const slackTeamId = visitor.channel.metadata.teamId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId, slackChannelId: "CROOM",
    allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  visitor.session.auth.current = visitor.session.auth.initiator = memberAuth("waka-slack", { orgId: f.orgId, userId: null, memberId: null }, {
    slackTeamId, slackThreadId: "CROOM:123.456", slackUserId: "UVISITOR", slackExternalSender: "true",
  });
  const tools = await dynamicEvaluate(docs)(visitor);
  const { docId } = await tools.publish_doc.execute({ title: "Digest", markdown: "First" }, visitor);
  const { ctx: internal } = await scheduledToolsContext(f, "CROOM:123.456");
  assert.equal(await workspaceDirectory(internal), "/team/workspace");
  assert.equal((await memoryGrant("organization", internal.session.auth, internal.abortSignal))?.writable, false);
  const { ctx, task } = await scheduledToolsContext(f, "CROOM:456.789", "org", true);
  await rememberSlackDocOwner(db, visitor.session.auth, task);
  assert.equal(await memoryGrant("organization", ctx.session.auth, ctx.abortSignal), undefined);
  assert.equal((await memoryGrant("task", ctx.session.auth, ctx.abortSignal))?.writable, true);
  await assert.rejects(sandboxSpace(ctx.session.auth), /unavailable/);
  assert.equal(await workspaceDirectory(ctx), SCRATCH_WORKSPACE);
  const change = { docId, expectedVersion: 1, markdown: "Second" };
  const updated = await tools.publish_doc.execute(change, ctx);
  assert.equal(updated.version, 2);
  const second = await tools.publish_doc.execute({ title: "Digest", markdown: "Today" }, ctx);
  const fromTask = await tools.publish_doc.execute({ ...change, docId: second.docId }, visitor);
  assert.equal(fromTask.version, 2);
  await db.update(tables.reminder).set({ instruction: "Different instructions" }).where(eq(tables.reminder.id, task.id));
  await assert.rejects(tools.publish_doc.execute({ ...change, expectedVersion: 2 }, ctx), /not_found/);
});

// Evaluate every file just as Eve assembles a turn, including single tools and conditional tool sets.
async function available(ctx: Context) {
  const names: string[] = [];
  const directory = new URL("../tools/", import.meta.url);
  for (const file of await readdir(directory)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const definition = (await import(new URL(file, directory).href)).default;
    const tools = isDynamicSentinel(definition) ? await dynamicEvaluate(definition)({ ...ctx, view: emptySessionView() }) : definition;
    if (tools) names.push(...("inputSchema" in tools ? [file.slice(0, -3)] : Object.keys(tools)));
  }
  return names.sort();
}

test("tool availability matrix covers internal Web, DM and channel chats, Slack Connect, personal and team runs", async t => {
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
  const f = await slackWorkspace(t);
  const { orgId, memberId, userId } = f;
  Object.assign(process.env, {
    WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: orgId, WAKA_FLAG_CLOUD_BROWSER: orgId, AISA_API_KEY: "fixture", OOMOL_PERSONAL_API_KEY: "fixture",
    OOMOL_PROJECT_API_KEY: "fixture", OOMOL_PROJECT_ID: "fixture",
    WAKA_SITES_ORGS: orgId, WAKA_SITES_VERCEL_TOKEN: "fixture", WAKA_SITES_VERCEL_TEAM_ID: "fixture", WAKA_SITES_NEON_API_KEY: "fixture", WAKA_SITES_NEON_ORG_ID: "fixture",
  });
  await db.update(tables.organization).set({ cloudBrowserEnabled: true }).where(eq(tables.organization.id, orgId));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, memberId));
  await db.insert(tables.connection).values({
    organizationId: orgId, provider: "shopify", accountLabel: "Store", ownerMemberId: null, connectedByUserId: userId,
    connectedAccountId: "ca", providerConfigId: "pc", remoteUserId: orgId, remoteProjectId: "fixture",
    status: "active", allowExternalChannels: true,
  });
  const [server] = await db.insert(tables.mcpServer).values({
    organizationId: orgId, name: "Reports", url: origin, allowExternalChannels: true,
  }).returning();
  const base = ["bash", "read_file", "write_file", "edit_file", "web_fetch", "send_file", "save_attachment", "search_files",
    "aisa_search", "aisa_get_schema", "aisa_quote", "aisa_run", "integration_search", "integration_describe",
    "integration_execute"];
  const documentTools = ["publish_doc", "read_doc", "list_docs", "export_doc_pdf"];
  const chat = ["manual", "ask_question", "aisa_set_budget", "schedule_task", "list_scheduled_tasks", "update_scheduled_task", "cancel_scheduled_task"];
  const internal = ["list_team_members", "use_browser"];
  const triggers = ["list_app_triggers", "list_event_triggers", "create_event_trigger", "test_event_trigger", "manage_event_trigger"];
  const interactive = ["integration_connect", "integration_manage", ...chat, ...internal, ...triggers, "usage_balance", "delete_doc", "manage_doc", "run_scheduled_task", "user_settings", "workspace_settings", "slack_channel_settings", "update_slack_channel_settings", "workspace_instructions", "update_workspace_instructions", "publish_site", "site_preview", "site_data", "site_domain"];
  const direct = ["connect_chat_app"];
  const history = ["read_slack_channel_history", "read_slack_channel_file"];
  const slack = [...history, "list_slack_channels", "send_slack_chart"];
  const manage = ["create_slack_channel", "invite_to_slack_channel", "join_slack_channel",
    "set_slack_channel_topic", "remove_from_slack_channel", "archive_slack_channel", "leave_slack_channel", "check_teammate_availability",
    "create_slack_canvas", "read_slack_canvas", "edit_slack_canvas",
    "create_slack_list", "read_slack_list", "edit_slack_list", "search_slack"];
  const run = [...internal, ...slack, "no_reply", "report_problem"];
  const all = new Set<string>();
  async function check(ctx: Context, expected: string[], memory: string[], documents = documentTools, common = base) {
    process.env.VERCEL = "1";
    const actual: string[] = await contextStorage.run(new ContextContainer(), () => available(ctx));
    assert.deepEqual(actual, [...common, ...documents, ...expected].sort());
    actual.forEach(name => all.add(name));
    process.env.WAKA_FLAG_UNIFIED_GOALS = orgId;
    const unified: string[] = await contextStorage.run(new ContextContainer(), async () => {
      await selectTaskTools(ctx.turn.id, ctx.session.auth);
      return available(ctx);
    });
    const replaced = ["list_scheduled_tasks", "cancel_scheduled_task", "list_event_triggers"];
    assert.deepEqual(unified, actual.includes("list_scheduled_tasks")
      ? [...actual.filter(name => !replaced.includes(name)), "tasks"].sort() : actual);
    unified.forEach(name => all.add(name));
    assert.deepEqual((await mcpForTurn(ctx)).ids, [server.id]);
    process.env.VERCEL = "";
    const grants: string[] = [];
    for (const slot of ["organization", "personal", "channel", "task"] as const) {
      const grant = await memoryGrant(slot, ctx.session.auth, ctx.abortSignal);
      if (grant) grants.push(slot + (grant.writable ? "+" : ""));
    }
    assert.deepEqual(grants, memory);
  }
  const web = f.makeContext("CROOM");
  const webSlack = [...history, "list_slack_channels", "post_to_slack_channel"];
  web.session.auth.current = web.session.auth.initiator = memberAuth("waka-web", f, { webThreadId: webThreadId(memberId) });
  await check(web, ["goal", ...interactive, ...direct, ...webSlack], ["organization+", "personal+"]);
  process.env.WAKA_FLAG_NATIVE_CLIENT = orgId;
  await check(web, ["goal", "read_other_chat", ...interactive, ...direct, ...webSlack], ["organization+", "personal+"]);
  await check(f.makeContext("DDM"), ["goal", ...interactive, ...direct, ...slack, ...manage, "send_slack_dm", "answer_slack_dm", "send_slack_form", "post_to_slack_channel"], ["organization+", "personal+"]);
  await check(f.makeContext("CROOM"), ["goal", ...interactive, ...slack, ...manage, "send_slack_dm", "send_slack_form", "post_to_slack_channel", "no_reply"], ["organization+", "channel+"]);
  const personal = await scheduledToolsContext(f, "DDM:123.456", "personal");
  await check(personal.ctx, [...run, "cancel_scheduled_task", "update_scheduled_task"], ["organization", "personal", "task+"]);
  const team = await scheduledToolsContext(f, "CROOM:123.456");
  await check(team.ctx, run, ["organization", "task+"]);
  const webTask = await scheduledToolsContext(f, "web");
  await check(webTask.ctx, [...internal, "no_reply", "report_problem"], ["organization", "task+"]);

  // A watched message adds exactly one tool to the same goal's timed checks.
  const threadId = webConversationThreadId(memberId, "goal-" + randomUUID());
  const owner = { organizationId: orgId, memberId, userId, app: "web" as const, threadId };
  const instruction = { title: "Orders", instruction: "Follow up on orders" };
  const goal = await startGoal(owner, { ...instruction, plan: ["Reply"], capMicros: BigInt(1000) });
  const connection = { organizationId: orgId, slackTeamId: web.channel.metadata.teamId, botUserId: "UBOT" };
  await createEventTrigger(owner, { kind: "slack_channel", name: "Orders", slackTeamId: connection.slackTeamId, slackChannelId: "CROOM" },
    { ...instruction, goal: { id: goal.id, match: { channel: ["CROOM"] } } });
  const checks: Context["session"]["auth"]["current"][] = [];
  await dispatchDueReminders(async job => { checks.push(job.auth); }, goal.nextRunAt!, { reminderIds: [goal.id] });
  const send = async (_: string, { auth }: { auth: typeof checks[number] }) => { checks.push(auth); };
  await receiveSlackMessage((() => ({ send })) as unknown as Parameters<typeof receiveSlackMessage>[0], connection,
    { type: "message", channel: "CROOM", user: "ULISTENER", ts: "12.0", text: "Order" });
  assert.equal(checks.length, 2);
  const checkTools = (current: typeof checks[number]): Promise<string[]> => contextStorage.run(new ContextContainer(), () =>
    available({ ...web, session: { ...web.session, auth: { current, initiator: current } } }));
  const timed = await checkTools(checks[0]);
  const triggered = await checkTools(checks[1]);
  assert.deepEqual(triggered, [...timed, "reply_to_slack_goal_message"].sort());
  assert.deepEqual(triggered.filter(name => name.includes("slack")), ["reply_to_slack_goal_message"]);
  triggered.forEach(name => all.add(name));

  f.room.external = true;
  const external = f.makeContext("CROOM");
  const slackTeamId = external.channel.metadata.teamId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId, slackTeamId, slackChannelId: "CROOM", allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  external.session.auth.current = external.session.auth.initiator = memberAuth("waka-slack", { orgId, userId: null, memberId: null }, {
    slackTeamId, slackThreadId: "CROOM:123.456", slackUserId: "UVISITOR", slackExternalSender: "true",
  });
  await check(external, [...chat, ...history, "post_to_slack_channel", "send_slack_chart", "publish_doc", "read_doc", "export_doc_pdf"], ["channel+"], [], base.filter(name => name !== "search_files"));

  const page = await readFile(new URL("../../../../docs/agent.md", import.meta.url), "utf8");
  const matrix = page.split("## Tool × Context Availability Matrix")[1]?.split("\n## ")[0];
  assert.ok(matrix);
  const documented = matrix.split("\n").filter(line => line.startsWith("| ")).flatMap(line =>
    [...line.split("|")[1].matchAll(/`(\w+)`/g)].map(match => match[1]));
  assert.deepEqual(documented.sort(), [...all].sort());
});
