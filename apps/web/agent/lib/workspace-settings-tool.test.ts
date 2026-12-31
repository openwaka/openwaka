import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { startFakeMcpServer } from "@waka/connector-client/testing";
import { db, requireRow, sealChannelSecret, tables } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser, zipFixture } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";
import { emptySessionView, foldEvents } from "eve/events";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { selectPlugin } from "../../lib/api/plugin-preview";
import { changePlugin, installedPlugins, installPlugin } from "../../lib/api/plugin-store";
import { zipUploadFiles } from "../../lib/api/skill-upload";
import { disabledManagedSkills } from "../../lib/api/managed-skills";
import { addMcpServer, editMcpServer } from "../../lib/api/mcp-servers";
import { inferApprovalLocale, SETTINGS_APPROVAL_HEADINGS } from "@waka/protocol/approval-copy";
import { resetAuthForTests } from "../../lib/auth/auth";
import { DICTIONARY } from "../../lib/i18n";
import { LOCALES } from "../../lib/locale";
import connectorBatch from "../hooks/connector-batch";
import workspaceSettings from "../tools/workspace_settings";
import { approvalCard } from "./approval-fixture";
import { localizeSlackApprovalCard } from "./approval-ux";
import { reasonCopy } from "./connector-approval-copy";
import { scriptedDecisions } from "./decision-fixture";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { captureSlackDms, slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const evaluate = dynamicEvaluate(workspaceSettings);
after(() => db.$client.end());

/** The Slack fixture's member as an admin or a member in web chat, with a second member in the team. */
async function setup(t: TestContext, role = "admin") {
  const f = await slackWorkspace(t);
  Object.assign(process.env, {
    WAKA_MODEL: "", WAKA_MODEL_BASE_URL: "", RESEND_API_KEY: "", WAKA_BILLING: "0", WAKA_MCP_ALLOW_PRIVATE: "1",
    BETTER_AUTH_SECRET: "local-test-secret-at-least-32-chars", BETTER_AUTH_URL: "http://localhost:3000",
  });
  resetAuthForTests();
  t.after(() => resetAuthForTests());
  await db.update(tables.member).set({ role }).where(eq(tables.member.id, f.memberId));
  const peer = await makeTestUser();
  t.after(() => dropTestUsers([peer]));
  await makeTestMember(f.orgId, peer);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.userId, peer));
  const chat = (userId: string, memberId: string) => {
    const ctx = f.makeContext("CROOM");
    ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", { orgId: f.orgId, userId, memberId });
    return ctx;
  };
  const ctx = chat(f.userId, f.memberId), peerCtx = chat(peer, `m-${f.orgId}-${peer}`);
  const { workspace_settings: tool } = await evaluate(ctx);
  const org = () => db.query.organization.findFirst({ where: { id: f.orgId } }).then(requireRow);
  const card = (input: Record<string, unknown>, context: unknown = ctx) => approvalCard(tool, input, context);
  const setRole = (next: string) => db.update(tables.member).set({ role: next }).where(eq(tables.member.id, f.memberId));
  return { f, ctx, peerCtx, tool, org, card, setRole, actor: { organizationId: f.orgId, userId: f.userId, role: "admin" } };
}

/** A workspace with these files, as the sandbox serves them. */
function withFiles(context: ReturnType<Awaited<ReturnType<typeof slackWorkspace>>["makeContext"]>, files: Record<string, Buffer>) {
  return { ...context, getSandbox: async () => ({
    async run({ command }: { command: string }) {
      const path = Object.keys(files).find(file => command.includes(`realpath -e -- '${file}'`));
      return command.startsWith("test -f ") ? { exitCode: path ? 0 : 1, stdout: path ? `${path}\n` : "", stderr: "" } : { exitCode: 0, stdout: "", stderr: "" };
    },
    readFile: async ({ path }: { path: string }) => files[path] ? new Blob([new Uint8Array(files[path])]).stream() : null,
  }) };
}

const png = (bytes: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(bytes - 8, 1)]);

const addApi = (organizationId: string, name: string, more: Partial<typeof tables.customApi.$inferInsert> = {}) => db.insert(tables.customApi).values({
  organizationId, name, slug: name.toLowerCase().replaceAll(" ", "-"), baseUrl: "https://1.1.1.1/path-key", allowedMethods: ["GET"], authType: "api_key_header",
  authMeta: { headerName: "X-Private-Key" }, credentialsSealed: sealChannelSecret(JSON.stringify({ secret: "key-value-123" })), ...more,
}).returning().then(([row]) => row!);

/** Accept every email and record it. */
function captureEmails(t: TestContext) {
  Object.assign(process.env, { RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "mail.example.test" });
  const sent: { to: string[]; subject: string }[] = [];
  const passed = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input instanceof Request ? input.url : input).startsWith("https://api.resend.com/")) return passed(input, init);
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ id: "sent" });
  });
  return sent;
}

test("a setting an admin asked for changes without a card, except when it reaches anyone outside or changes when Setall asks", async t => {
  const { f, peerCtx, card, org, actor } = await setup(t);
  assert.ok((await addMcpServer(actor, { name: "Orders", url: "https://orders.example.test/mcp", auth: { type: "none" } })).ok);
  await addApi(f.orgId, "Billing");
  const { say, model, states } = scriptedDecisions(t, f.userId);
  say("Rename the team to Acme Labs");
  await contextStorage.run(new ContextContainer(), async () => {
    const rename = card({ action: "update_org", name: "Acme Labs" });
    assert.equal(await rename.request(), "approved");
    assert.match(states[0]!, /Action: workspace_settings\.update_org\n[^]*"change":"Change settings for the whole team\?"[^]*"to":"Acme Labs"/);
    assert.equal((await rename.unapproved()).ok, true);
    assert.equal((await org()).name, "Acme Labs");
    const off = card({ action: "manage_mcp_server", server: "Orders", enabled: false });
    assert.equal(await off.request(), "approved");
    assert.equal((await off.unapproved()).ok, true);
    assert.equal(await card({ action: "manage_mcp_server", server: "Orders", enabled: true }).request(), "approved");
    const domain = "acme-" + randomUUID().slice(0, 8) + ".test";
    await db.update(tables.user).set({ email: "admin@" + domain, emailVerified: true }).where(eq(tables.user.id, f.userId));
    const invite = card({ action: "invite_members", emails: ["new@" + domain] });
    assert.equal(await invite.request(), "approved");
    assert.match(states.at(-1)!, /Invites these colleagues[^]*new@acme-/);
    assert.equal((await invite.unapproved()).ok, true);
    const asked = states.length;
    for (const input of [
      { action: "invite_members", emails: ["new@" + domain, "someone@partner.test"] },
      { action: "invite_members", emails: Array.from({ length: 10 }, (_, i) => `new${i}@${domain}`) },
      { action: "manage_custom_api", api: "Billing", permission: { actionId: "GET", mode: "ask" } }, { action: "invite_members", emails: ["new@example.test"] },
    ]) {
      const wide = card({ ...input, language: "en" });
      assert.equal(await wide.request(), "user-approval", input.action);
      await assert.rejects(wide.unapproved, /fresh approval/);
    }
    assert.equal(states.length, asked, "these never reach the model");
    assert.equal((await card({ action: "update_org", name: "Mine" }, peerCtx).request() as unknown as { type: string }).type, "denied");
    model.error = true;
    assert.equal(await card({ action: "update_org", name: "Other" }).request(), "user-approval", "without the model, a setting waits");
    model.error = false;
    model.asked = 0.64;
    const extra = card({ action: "toggle_system_routine", routine: "workflow_discovery", enabled: true, language: "en" });
    assert.equal(await extra.request(), "user-approval");
    assert.ok(extra.prompt().endsWith("\n\n" + reasonCopy.unrequested.en));
  });
});

test("reads need no approval and never expose a server's address, keys or header names", async t => {
  const { ctx, peerCtx, tool, card, actor } = await setup(t);
  const fake = await startFakeMcpServer({ tools: [{ name: "list_orders", description: "secret-description" }], requireHeaders: { "x-private-key": "key-value-123" }, echoCredentials: true });
  t.after(() => fake.close());
  const auth = (value: string) => ({ type: "headers", headers: [{ name: "X-Private-Key", value }] });
  assert.ok((await addMcpServer(actor, { name: "Orders", url: `${fake.url}?token=query-456`, auth: auth("key-value-123") })).ok);
  assert.ok((await addMcpServer(actor, { name: "Broken", url: `${fake.url}?token=query-456`, auth: auth("wrong-key-789") })).ok);
  const secret = /key-value|wrong-key|query-456|127\.0\.0\.1|localhost|private-key|secret-description|https?:/i;

  for (const [context, isAdmin] of [[ctx, true], [peerCtx, false]] as const) {
    assert.equal(await card({ action: "get_settings" }, context).request(), "not-applicable");
    const settings = await tool.execute({ action: "get_settings" }, context);
    assert.deepEqual([settings.isAdmin, settings.memberCount], [isAdmin, 2]);
    assert.deepEqual(settings.mcpServers.map((server: { name: string }) => server.name).sort(), ["Broken", "Orders"]);
    assert.deepEqual(Object.keys(settings.mcpServers[0]).sort(), ["auth", "enabled", "name"]);
    assert.ok(settings.managedSkills.length > 0 && settings.managedSkills.every((skill: { enabled: boolean }) => skill.enabled));
    assert.doesNotMatch(JSON.stringify(settings), secret);
    const { templates } = await tool.execute({ action: "list_templates", language: "de" }, context);
    assert.ok(templates.length > 0 && templates.every((item: { title: string }) => item.title));
  }

  const works = await tool.execute({ action: "test_mcp_server", server: "Orders" }, ctx);
  assert.deepEqual(works, { ok: true, server: "Orders", toolCount: 1, tools: ["list_orders"] });
  const broken = await tool.execute({ action: "test_mcp_server", server: "Broken" }, ctx);
  assert.equal(broken.ok, false);
  assert.doesNotMatch(JSON.stringify(broken), secret);
  await assert.rejects(tool.execute({ action: "test_mcp_server", server: "Orders" }, peerCtx), /Only a team admin/);
  await assert.rejects(tool.execute({ action: "test_mcp_server", server: "orders" }, ctx), /exact name/);
});

test("update_org shows old and new values, saves them once and reports the change without content", async t => {
  const { ctx, f, org, card } = await setup(t);
  await db.update(tables.organization).set({ name: "North" }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.member).set({ defaultModel: "anthropic/claude-haiku-5.5" }).where(eq(tables.member.id, f.memberId));
  const events = captureProductEvents(t);
  const input = { action: "update_org", name: "North  wind", locale: "de", timeZone: "Europe/Berlin", defaultModel: "anthropic/claude-opus-5.6", language: "en" };
  const review = card(input);
  await assert.rejects(review.unapproved, /fresh approval/);
  assert.equal(await review.approve(), [
    "Change settings for the whole team?", "Team name · North → North wind", "Reply language · Same as the message → Deutsch",
    "Time zone · Not set → Europe/Berlin", "Default model · Claude Sonnet 5.6 → Claude Opus 5.6", "Members affected (no model of their own) · 1",
  ].join("\n"));
  assert.equal((await org()).name, "North");
  const saved = await review.execute();
  assert.deepEqual([saved.ok, saved.name, saved.locale, saved.timeZone, saved.defaultModel], [true, "North wind", "de", "Europe/Berlin", "anthropic/claude-opus-5.6"]);
  const row = await org();
  assert.deepEqual([row.name, row.replyLanguage, row.timeZone, row.defaultModel], ["North wind", "de", "Europe/Berlin", "anthropic/claude-opus-5.6"]);
  const sent = [await events.next(), await events.next(), await events.next()].map(ownProperties);
  assert.deepEqual(sent.map(({ source, scope, setting_class }) => [source, scope, setting_class]).sort(),
    [["agent", "team", "language"], ["agent", "team", "time_zone"], ["agent", "team", "workspaceDefaultModel"]]);
  await events.none();
  await assert.rejects(async () => review.execute(), /fresh approval/);
  // The approved call never signs the admin in.
  assert.equal(await db.$count(tables.session, eq(tables.session.userId, f.userId)), 0);
  assert.equal(await card({ action: "update_org", locale: null, timeZone: null, defaultModel: null }, ctx).request(), "user-approval");
});

test("an admin turns on cover and a routine only by approving the exact change", async t => {
  const { ctx, peerCtx, f, tool, org, card } = await setup(t);
  const events = captureProductEvents(t);
  const settings = await tool.execute({ action: "get_settings" }, peerCtx);
  assert.equal(settings.coverOutOfOffice, false);
  assert.deepEqual(settings.systemRoutines.map((item: { routine: string; enabled: boolean }) => [item.routine, item.enabled]), [["heartbeat", true], ["workflow_discovery", false]]);

  const cover = card({ action: "update_org", coverOutOfOffice: true, language: "en" });
  assert.equal(await cover.approve(), "Change settings for the whole team?\nCover for out-of-office teammates · Off → On");
  assert.equal((await org()).coverOutOfOffice, false);
  assert.equal((await cover.execute()).coverOutOfOffice, true);
  assert.equal((await org()).coverOutOfOffice, true);

  const start = { action: "toggle_system_routine", routine: "workflow_discovery", enabled: true };
  const review = card({ ...start, language: "de" });
  assert.match(await review.approve(), /Wiederkehrende Arbeit erkennen · Deaktiviert → Aktiviert$/);
  assert.deepEqual(await review.execute(), { ok: true, routine: "workflow_discovery", enabled: true });
  const rows = await db.query.proactiveRoutineState.findMany({ where: { organizationId: f.orgId }, orderBy: { kind: "asc" } });
  assert.deepEqual(rows.map(row => [row.kind, row.status]), [["workflow_discovery", "active"]]);
  const sent = [await events.next(), await events.next()].map(ownProperties);
  assert.deepEqual(sent.map(item => [item.source, item.enabled ?? item.action]), [["agent", true], ["agent", "resume"]]);

  assert.notEqual(await card(start, ctx).request(), "user-approval", "already on");
  assert.notEqual(await card({ ...start, enabled: false }, peerCtx).request(), "user-approval", "members cannot change it");
});

test("the cloud browser is switched in chat by an admin with a card, and only where the installation offers it", async t => {
  const { ctx, peerCtx, f, tool, org, card } = await setup(t);
  const before = process.env.WAKA_FLAG_CLOUD_BROWSER;
  t.after(() => { process.env.WAKA_FLAG_CLOUD_BROWSER = before ?? ""; });
  const read = async (context: unknown) => (await tool.execute({ action: "get_settings" }, context)).cloudBrowserEnabled;
  const change = { action: "update_org", cloudBrowserEnabled: true, language: "en" };
  process.env.WAKA_FLAG_CLOUD_BROWSER = "someone-else";
  assert.equal(await read(ctx), undefined);
  assert.match(await card(change).denial(), /does not offer the cloud browser/);

  process.env.WAKA_FLAG_CLOUD_BROWSER = f.orgId;
  assert.deepEqual([await read(ctx), await read(peerCtx)], [false, false]);
  assert.match(await card(change, peerCtx).denial(), /Only a team admin/);
  const review = card(change);
  await assert.rejects(review.unapproved, /fresh approval/);
  assert.equal(await review.approve(), "Change settings for the whole team?\nUse websites in a cloud browser · Off → On");
  assert.equal((await org()).cloudBrowserEnabled, false);
  assert.equal((await review.execute()).cloudBrowserEnabled, true);
  assert.equal((await org()).cloudBrowserEnabled, true);

  const off = card({ ...change, cloudBrowserEnabled: false });
  assert.match(await off.approve(), /On → Off$/);
  process.env.WAKA_FLAG_CLOUD_BROWSER = "";
  await assert.rejects(async () => off.execute(), /does not offer the cloud browser/);
  assert.equal((await org()).cloudBrowserEnabled, true);
});

test("a stored model that was retired counts as its successor", async t => {
  const { ctx, f, tool, card } = await setup(t);
  await db.update(tables.organization).set({ defaultModel: "anthropic/claude-opus-5.5" }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.member).set({ defaultModel: "anthropic/claude-opus-5.5" }).where(eq(tables.member.id, f.memberId));
  assert.equal((await tool.execute({ action: "get_settings" }, ctx)).defaultModel, "anthropic/claude-opus-5.6");
  const prompt = await card({ action: "update_org", defaultModel: "anthropic/claude-sonnet-5.6", language: "en" }).approve();
  assert.match(prompt, /Claude Opus 5\.6 → Claude Sonnet 5\.6/);
  assert.match(prompt, /no model of their own\) · 1$/, "the member who chose the retired model keeps their own");
  assert.match(await card({ action: "update_org", defaultModel: "anthropic/claude-opus-5.5" }).denial(), /not available/);
  process.env.WAKA_BILLING = "1";
  assert.equal((await tool.execute({ action: "get_settings" }, ctx)).availableModels.length, 1);
  assert.match(await card({ action: "update_org", defaultModel: "anthropic/claude-opus-5.6" }).denial(), /Upgrade to Team/);
});

test("a change is refused when the plan, the answer or the admin's rights are not what was approved", async t => {
  const { f, peerCtx, org, card, setRole } = await setup(t);
  const rename = { action: "update_org", name: "Renamed" };
  const before = (await org()).name;
  const missing = card(rename);
  assert.equal(await missing.request(), "user-approval");
  await assert.rejects(async () => missing.execute(), /fresh approval/);
  const denied = card(rename);
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  const other = card(rename);
  await other.request();
  assert.equal((await other.answer("approve", peerCtx.session.auth.current!)).status, "rejected");
  await assert.rejects(async () => other.execute(), /fresh approval/);
  const swapped = card(rename);
  await swapped.approve();
  await assert.rejects(async () => swapped.execute({ action: "update_org", name: "Something else" }), /changed in the meantime/);
  const stale = card(rename);
  await stale.approve();
  await db.update(tables.organization).set({ name: "Moved on" }).where(eq(tables.organization.id, f.orgId));
  await assert.rejects(async () => stale.execute(), /changed in the meantime/);
  await db.update(tables.organization).set({ name: before }).where(eq(tables.organization.id, f.orgId));
  const model = card({ action: "update_org", defaultModel: "anthropic/claude-opus-5.6" });
  await model.approve();
  await db.update(tables.member).set({ defaultModel: "anthropic/claude-haiku-5.5" }).where(eq(tables.member.id, f.memberId));
  await assert.rejects(async () => model.execute(), /changed in the meantime/, "another number of people is affected");
  const demoted = card(rename);
  await demoted.approve();
  await setRole("member");
  await assert.rejects(async () => demoted.execute(), /Only a team admin/);
  assert.deepEqual([(await org()).name, (await org()).defaultModel], [before, null]);
});

test("members are refused every team change, and invalid requests never reach a card", async t => {
  const { peerCtx, card } = await setup(t);
  const { managedSkillNames } = await import("../../lib/api/managed-skills");
  for (const input of [
    { action: "update_org", name: "Mine" }, { action: "toggle_managed_skill", skill: managedSkillNames[0], enabled: false },
    { action: "manage_mcp_server", server: "Orders", enabled: false }, { action: "invite_members", emails: ["new@example.test"] },
    { action: "manage_custom_api", api: "Order desk", enabled: false }, { action: "resend_invitations", emails: ["new@example.test"] },
    { action: "revoke_invitations", emails: ["new@example.test"] }, { action: "turn_off_invite_link" },
    { action: "set_teams_access", emails: ["new@example.test"], teamsAccess: "allow" }, { action: "set_teams_channel_model", channel: "deals", defaultModel: null },
  ]) assert.match(await card(input, peerCtx).denial(), /Only a team admin/, input.action);
  for (const [input, reason] of [
    [{ action: "update_org" }, /at least one/], [{ action: "update_org", name: " " }, /1–64/], [{ action: "update_org", timeZone: "Mars/Base" }, /IANA/],
    [{ action: "update_org", defaultModel: "vendor/unknown" }, /not available/], [{ action: "update_org", emails: ["a@example.test"] }, /does not take emails/],
    [{ action: "toggle_managed_skill", skill: "team-made", enabled: false }, /not a built-in/],
    [{ action: "toggle_managed_skill", skill: managedSkillNames[0], enabled: true }, /already on/],
    [{ action: "manage_mcp_server", server: "Nope", enabled: true }, /No MCP server/],
    [{ action: "invite_members", emails: ["nope"] }, /valid email/], [{ action: "invite_members", emails: ["slack-t1-u1@slack.invalid"] }, /valid email/],
    [{ action: "invite_members", emails: Array.from({ length: 21 }, (_, i) => `p${i}@example.test`) }, /./],
    [{ action: "invite_members", emails: ["a@example.test"], role: "admin" }, /./], [{ action: "manage_mcp_server", server: "Nope", url: "https://x.test" }, /./],
    [{ action: "manage_mcp_server", server: "Nope", allowExternalChannels: true }, /./], [{ action: "request_credits" }, /does not use credits/],
    [{ action: "remove_member" }, /./], [{ action: "revoke_invitations" }, /valid email/],
    [{ action: "turn_off_invite_link", enabled: true }, /does not take enabled/], [{ action: "reply_without_mention", enabled: true }, /./],
  ] as const) assert.match(await card(input).denial(), reason, JSON.stringify(input));
});

test("Setall's name and the team picture change from chat, and null restores the default", async t => {
  const { ctx, peerCtx, f, tool, org, card } = await setup(t);
  const small = png(3_000), chat = withFiles(ctx, { "/workspace/logo.png": small, "/workspace/huge.png": png(160_000), "/workspace/notes.txt": Buffer.from("not a picture") });
  const settings = () => tool.execute({ action: "get_settings" }, ctx);
  assert.deepEqual([(await settings()).wakaName, (await settings()).hasPicture], ["Setall", false]);
  const input = { action: "update_org", wakaName: "  Momo  desk ", logo: "/workspace/logo.png", language: "en" };
  const review = card(input, chat);
  assert.equal(await review.approve(), "Change settings for the whole team?\nSetall's name · Setall → Momo desk\nTeam picture · Not set → logo.png");
  assert.deepEqual([(await org()).wakaName, (await org()).logo], [null, null], "nothing changes before approval");
  const pins = await db.query.chatStateCache.findMany({ where: { keyPrefix: "workspace-settings-target" } });
  assert.doesNotMatch(JSON.stringify(pins), /base64/, "the approval keeps only the picture's digest");
  const saved = await review.execute();
  assert.deepEqual([saved.wakaName, saved.hasPicture], ["Momo desk", true]);
  assert.doesNotMatch(JSON.stringify(saved), /base64/);
  assert.deepEqual([(await org()).wakaName, (await org()).logo], ["Momo desk", `data:image/png;base64,${small.toString("base64")}`]);
  assert.match(await card(input, chat).denial(), /differs from the current one/, "the same picture again");

  assert.match(await card({ action: "update_org", logo: "/workspace/huge.png" }, chat).denial(), /PNG, JPEG or WebP file of at most 149 KB/);
  assert.match(await card({ action: "update_org", logo: "/workspace/notes.txt" }, chat).denial(), /PNG, JPEG or WebP/);
  assert.match(await card({ action: "update_org", logo: "/workspace/missing.png" }, chat).denial(), /existing file/);
  assert.match(await card({ action: "update_org", logo: "/member/other/logo.png" }, chat).denial(), /./);
  assert.match(await card({ action: "update_org", wakaName: "x".repeat(33) }).denial(), /at most 32 characters/);
  for (const change of [{ wakaName: "Mine" }, { logo: null }]) assert.match(await card({ action: "update_org", ...change }, peerCtx).denial(), /Only a team admin/);

  // Another picture in the same file is not what was approved.
  const files = { "/workspace/logo.png": png(4_000) };
  const swapped = card({ action: "update_org", logo: "/workspace/logo.png" }, withFiles(ctx, files));
  await swapped.approve();
  files["/workspace/logo.png"] = png(5_000);
  await assert.rejects(async () => swapped.execute(), /changed in the meantime/);

  const denied = card({ action: "update_org", wakaName: null, logo: null });
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  const restore = card({ action: "update_org", wakaName: null, logo: null, language: "en" });
  assert.equal(await restore.approve(), "Change settings for the whole team?\nSetall's name · Momo desk → Setall\nTeam picture · Current version → Not set");
  await restore.execute();
  assert.deepEqual([(await org()).wakaName, (await org()).logo], [null, null]);
  assert.match(await card({ action: "update_org", wakaName: "Setall" }).denial(), /differs/, "the default name is stored as no name");
  const room = card({ action: "update_org", wakaName: "Momo" }, f.makeContext("CROOM"));
  await room.approve();
  assert.equal((await room.execute()).wakaName, "Momo");
});

test("invitations are listed in private only, and revoked or sent again by address", async t => {
  const { f, ctx, peerCtx, tool, card, setRole } = await setup(t);
  const emails = captureEmails(t), room = f.makeContext("CROOM");
  const invite = card({ action: "invite_members", emails: ["one@example.test", "two@example.test", "late@example.test"] });
  await invite.approve();
  await invite.execute();
  const rows = () => db.query.invitation.findMany({ where: { organizationId: f.orgId }, orderBy: { createdAt: "asc" } });
  const of = async (email: string) => (await rows()).filter(row => row.email === email).map(row => row.status).sort();
  await db.update(tables.invitation).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(tables.invitation.email, "late@example.test"));
  await db.insert(tables.invitation).values({ id: `boss-${f.orgId}`, organizationId: f.orgId, email: "boss@example.test", role: "admin", status: "pending", expiresAt: new Date(Date.now() + 1e7), inviterId: f.userId });
  emails.length = 0;

  assert.equal(await card({ action: "list_invitations" }).request(), "not-applicable");
  const { invitations } = await tool.execute({ action: "list_invitations" }, ctx);
  assert.deepEqual(invitations.map((item: Record<string, unknown>) => [item.email, item.role, item.invitedBy, item.expired]).sort(), [
    ["boss@example.test", "admin", "Member", false], ["late@example.test", "member", "Member", true],
    ["one@example.test", "member", "Member", false], ["two@example.test", "member", "Member", false],
  ]);
  assert.doesNotMatch(JSON.stringify(invitations), /http|boss-/, "no link or invitation ID");
  for (const channel of ["CROOM", "GROOM"]) {
    assert.equal((await tool.execute({ action: "list_invitations" }, f.makeContext(channel))).invitations.length, 4);
  }
  await assert.rejects(tool.execute({ action: "list_invitations" }, peerCtx), /Only a team admin/);
  assert.equal((await tool.execute({ action: "list_invitations" }, f.makeContext("DADMIN"))).invitations.length, 4);

  const resend = card({ action: "resend_invitations", emails: ["ONE@example.test", "late@example.test"], language: "en" }, room);
  assert.match(await resend.approve(), /^Send these invitations again\?\nTeam · .+\nRole · Member\n• one@example\.test\n• late@example\.test$/);
  assert.equal(emails.length, 0);
  assert.deepEqual(await resend.execute(), { ok: true, resent: ["one@example.test", "late@example.test"], failed: [] });
  assert.deepEqual(emails.flatMap(mail => mail.to).sort(), ["late@example.test", "one@example.test"]);
  assert.deepEqual([await of("one@example.test"), await of("late@example.test")], [["pending"], ["canceled", "pending"]], "an open invitation is kept, an expired one is replaced");

  const denied = card({ action: "revoke_invitations", emails: ["one@example.test"] }, room);
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  const revoke = card({ action: "revoke_invitations", emails: ["one@example.test"], language: "en" }, room);
  const stale = card({ action: "revoke_invitations", emails: ["one@example.test"] }, room);
  await stale.approve();
  assert.match(await revoke.approve(), /^Revoke these invitations\?\nTeam · .+\n• one@example\.test$/);
  assert.deepEqual(await revoke.execute(), { ok: true, revoked: ["one@example.test"] });
  assert.deepEqual([await of("one@example.test"), await of("two@example.test")], [["canceled"], ["pending"]]);
  await assert.rejects(async () => stale.execute(), /No pending invitation for one@example\.test/);
  const extended = card({ action: "revoke_invitations", emails: ["two@example.test"] });
  await extended.approve();
  await db.update(tables.invitation).set({ expiresAt: new Date(Date.now() + 9e8) }).where(eq(tables.invitation.email, "two@example.test"));
  await assert.rejects(async () => extended.execute(), /changed in the meantime/);

  assert.match(await card({ action: "revoke_invitations", emails: ["stranger@example.test"] }).denial(), /No pending invitation for stranger/);
  assert.match(await card({ action: "resend_invitations", emails: ["boss@example.test"] }).denial(), /as an admin is sent again on the Members page/);
  const boss = card({ action: "revoke_invitations", emails: ["boss@example.test"] });
  await boss.approve();
  await boss.execute();
  assert.deepEqual(await of("boss@example.test"), ["canceled"]);
  process.env.RESEND_API_KEY = "";
  assert.match(await card({ action: "resend_invitations", emails: ["two@example.test"] }).denial(), /does not send email/);
  assert.equal(await db.$count(tables.session, eq(tables.session.userId, f.userId)), 0);
  await setRole("member");
  for (const action of ["resend_invitations", "revoke_invitations"]) assert.match(await card({ action, emails: ["two@example.test"] }, room).denial(), /Only a team admin/);
});

test("an admin turns off the invite link, and chat never shows it", async t => {
  const { f, org, card, setRole, tool, ctx } = await setup(t);
  const off = { action: "turn_off_invite_link", language: "en" }, room = f.makeContext("CROOM");
  assert.match(await card(off).denial(), /no invite link/);
  const setToken = (inviteToken: string) => db.update(tables.organization).set({ inviteToken }).where(eq(tables.organization.id, f.orgId));
  await setToken("link-token-one");
  const stale = card(off);
  await stale.approve();
  await setToken("link-token-two");
  await assert.rejects(async () => stale.execute(), /changed in the meantime/, "the link was reset");
  const denied = card(off);
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  assert.equal((await org()).inviteToken, "link-token-two");

  const review = card(off, room);
  assert.equal(await review.approve(), "Change settings for the whole team?\nInvite link · On → Off\nThe link stops working right away. People who already joined stay.");
  assert.doesNotMatch(JSON.stringify([await db.query.chatStateCache.findMany(), await tool.execute({ action: "get_settings" }, ctx)]), /link-token/);
  assert.deepEqual(await review.execute(), { ok: true, inviteLink: "off" });
  assert.equal((await org()).inviteToken, null);
  await setToken("link-token-three");
  await setRole("member");
  assert.match(await card(off, room).denial(), /Only a team admin/);
});

test("custom APIs are renamed, turned off and reviewed for external access", async t => {
  const { f, ctx, peerCtx, tool, card } = await setup(t);
  const api = await addApi(f.orgId, "Order desk"), draft = await addApi(f.orgId, "Draft", { credentialsSealed: null });
  await addApi(f.orgId, "Reports", { allowExternalChannels: true });
  const row = (id = api.id) => db.query.customApi.findFirst({ where: { id } }).then(requireRow);
  const events = captureProductEvents(t);
  const settings = await tool.execute({ action: "get_settings" }, f.makeContext("CROOM"));
  assert.deepEqual(settings.customApis, [{ name: "Draft", enabled: true }, { name: "Order desk", enabled: true }, { name: "Reports", enabled: true, openToExternalChannels: true }]);
  assert.doesNotMatch(JSON.stringify(settings), /1\.1\.1\.1|path-key|Private-Key|key-value/);

  const manage = (input: Record<string, unknown>, context: unknown = ctx) => card({ action: "manage_custom_api", api: "Order desk", language: "en", ...input }, context);
  const review = manage({ newName: " Orders ", enabled: false }, f.makeContext("CROOM"));
  assert.equal(await review.approve(), "Change this custom API for the whole team?\nName · Order desk → Orders\nStatus · On → Off");
  assert.deepEqual([(await row()).name, (await row()).enabled], ["Order desk", true]);
  assert.deepEqual(await review.execute(), { ok: true, api: "Orders", enabled: false });
  const saved = await row();
  assert.deepEqual([saved.name, saved.enabled, saved.baseUrl, saved.authMeta, saved.credentialsSealed], ["Orders", false, api.baseUrl, api.authMeta, api.credentialsSealed]);

  const denied = manage({ api: "Orders", enabled: true });
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  const stale = manage({ api: "Orders", enabled: true });
  await stale.approve();
  await db.update(tables.customApi).set({ allowExternalChannels: true }).where(eq(tables.customApi.id, api.id));
  await assert.rejects(async () => stale.execute(), /fresh approval/, "a new approval must warn about external channels");
  await events.none();
  const close = manage({ api: "Orders", enabled: true, allowExternalChannels: false });
  assert.equal(await close.approve(), "Change this custom API for the whole team?\nName · Orders\nStatus · Off → On\nAllow in external channels · On → Off");
  assert.deepEqual(await close.execute(), { ok: true, api: "Orders", enabled: true, openToExternalChannels: false });
  assert.deepEqual([(await row()).enabled, (await row()).allowExternalChannels], [true, false]);
  const { source, external_access, kind } = ownProperties(await events.next());
  assert.deepEqual([source, external_access, kind], ["agent", false, "custom_api"]);

  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  for (const [input, reason] of [
    [{ api: "Nope", enabled: false }, /No custom API named/], [{ api: undefined, enabled: false }, /Name the custom API/], [{ api: "Orders", newName: "reports" }, /already taken/],
    [{ api: "Orders", newName: "x".repeat(61) }, /1–60 characters/], [{ api: "Orders", allowExternalChannels: false }, /Nothing changed/], [{ api: "Orders", enabled: true }, /Nothing changed/],
    [{ api: "Draft", newName: "Ready" }, /key is not entered/], [{ api: "Orders", baseUrl: "https://x.test" }, /./], [{ api: "Orders", allowExternalChannels: true }, /External channels are unavailable/],
  ] as const) assert.match(await manage(input).denial(), reason, JSON.stringify(input));
  assert.match(await manage({ api: "Orders", enabled: false }, peerCtx).denial(), /Only a team admin/);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const reopen = manage({ api: "Orders", allowExternalChannels: true });
  assert.match(await reopen.approve(), /Off → On.*\nPeople outside/);
  await reopen.execute();
  assert.equal((await row()).allowExternalChannels, true);
  assert.match(await manage({ api: "Orders", allowExternalChannels: true }).denial(), /Nothing changed/);
  const pause = manage({ api: "Draft", enabled: false });
  await pause.approve();
  await pause.execute();
  assert.equal((await row(draft.id)).enabled, false, "an API without a key can still be turned off");
});

test("an MCP server can be opened and closed to external channels from chat", async t => {
  const { ctx, card, actor, tool } = await setup(t);
  const added = await addMcpServer(actor, { name: "Orders", url: "https://mcp.example.com/mcp" });
  assert.ok(added.ok);
  const open = () => db.update(tables.mcpServer).set({ allowExternalChannels: true }).where(eq(tables.mcpServer.id, added.server.id));
  const isOpen = async () => (await db.query.mcpServer.findFirst({ where: { id: added.server.id } }))!.allowExternalChannels;
  const input = { action: "manage_mcp_server", server: "Orders", allowExternalChannels: false, language: "en" };
  assert.match(await card(input).denial(), /Nothing changed/);
  await open();
  assert.equal((await tool.execute({ action: "get_settings" }, ctx)).mcpServers[0].openToExternalChannels, true);
  const review = card(input);
  assert.equal(await review.approve(), "Change this MCP server for the whole team?\nName · Orders\nAllow in external channels · On → Off");
  assert.equal(await isOpen(), true);
  assert.deepEqual(await review.execute(), { ok: true, server: "Orders", enabled: true, openToExternalChannels: false });
  assert.equal(await isOpen(), false);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = actor.organizationId;
  const reopen = card({ action: input.action, server: input.server, allowExternalChannels: true, language: "en" });
  assert.match(await reopen.approve(), /Off → On.*\nPeople outside/);
  await reopen.execute();
  assert.equal(await isOpen(), true);
});

test("managed skills and MCP servers change only as the card says", async t => {
  const { f, card, actor, tool, ctx } = await setup(t);
  const { managedSkillNames } = await import("../../lib/api/managed-skills");
  const skill = managedSkillNames[0]!;
  const off = card({ action: "toggle_managed_skill", skill, enabled: false, language: "en" });
  assert.equal(await off.approve(), `Turn off this skill for the whole team?\n${skill}`);
  assert.deepEqual(await off.execute(), { ok: true, skill, enabled: false });
  assert.deepEqual(await disabledManagedSkills(workspaceBlobStore().objects(), f.orgId), [skill]);
  assert.equal((await tool.execute({ action: "get_settings" }, ctx)).managedSkills.find((item: { name: string }) => item.name === skill).enabled, false);
  const on = card({ action: "toggle_managed_skill", skill, enabled: true });
  await on.approve();
  await on.execute();
  assert.deepEqual(await disabledManagedSkills(workspaceBlobStore().objects(), f.orgId), []);

  const added = await addMcpServer(actor, { name: "Orders", url: "https://mcp.example.com/path-key/mcp", auth: { type: "bearer", token: "tok-123" } });
  assert.ok(added.ok);
  assert.ok((await addMcpServer(actor, { name: "Reports", url: "https://mcp.example.com/mcp" })).ok);
  const server = () => db.query.mcpServer.findFirst({ where: { id: added.server.id } }).then(requireRow);
  const before = await server();
  assert.match(await card({ action: "manage_mcp_server", server: "Orders", newName: "Reports" }).denial(), /taken/);
  assert.match(await card({ action: "manage_mcp_server", server: "Orders", enabled: true }).denial(), /already/);
  const change = card({ action: "manage_mcp_server", server: "Orders", newName: " Order  desk ", enabled: false, language: "en" });
  const text = await change.approve();
  assert.match(text, /^Change this MCP server for the whole team\?\nName · Orders → Order desk\nStatus · On → Off$/);
  assert.deepEqual(await change.execute(), { ok: true, server: "Order desk", enabled: false });
  const saved = await server();
  assert.deepEqual([saved.name, saved.enabled, saved.url, saved.headersCiphertext, saved.allowExternalChannels],
    ["Order desk", false, before.url, before.headersCiphertext, false]);

  const stale = card({ action: "manage_mcp_server", server: "Order desk", enabled: true });
  await stale.approve();
  await db.update(tables.mcpServer).set({ allowExternalChannels: true }).where(eq(tables.mcpServer.id, added.server.id));
  // Turning it on now would also open it to external channels.
  await assert.rejects(async () => stale.execute(), /fresh approval/);
  assert.match(await card({ action: "manage_mcp_server", server: "Order desk", enabled: true, language: "en" }).approve(), /People outside/);
  assert.equal((await server()).enabled, false);
  assert.ok((await editMcpServer(actor, added.server.id, { allowExternalChannels: false })).ok);
});

test("invite_members lists every address, invites members only and sends no admin link to chat", async t => {
  const { f, card, org } = await setup(t);
  const emails = captureEmails(t);
  const review = card({ action: "invite_members", emails: ["New@Example.test", "new@example.test", "second@example.test"], language: "en" });
  const text = await review.approve();
  assert.equal(text, `Invite these people to the team?\nTeam · ${(await org()).name}\nRole · Member\n• new@example.test\n• second@example.test`);
  assert.equal(emails.length, 0);
  assert.deepEqual(await review.execute(), { ok: true, invited: ["new@example.test", "second@example.test"], failed: [] });
  const invitations = await db.query.invitation.findMany({ where: { organizationId: f.orgId } });
  assert.deepEqual(invitations.map(item => [item.email, item.role, item.status, item.inviterId]).sort(), [
    ["new@example.test", "member", "pending", f.userId], ["second@example.test", "member", "pending", f.userId],
  ]);
  assert.deepEqual(emails.flatMap(mail => mail.to).sort(), ["new@example.test", "second@example.test"]);

  const member = (await db.query.user.findFirst({ where: { id: f.userId } }))!.email;
  const mixed = card({ action: "invite_members", emails: [member, "third@example.test"] });
  await mixed.approve();
  const result = await mixed.execute() as { invited: string[]; failed: { email: string; reason: string }[] };
  assert.deepEqual([result.invited, result.failed.map(item => item.email)], [["third@example.test"], [member]]);
  assert.doesNotMatch(JSON.stringify(result), /http|invitationId/);
  assert.equal(await db.$count(tables.session, eq(tables.session.userId, f.userId)), 0);

  process.env.RESEND_API_KEY = "";
  const silent = card({ action: "invite_members", emails: ["fourth@example.test"] });
  await silent.approve();
  assert.match(String((await silent.execute()).note), /Members page/);
});

test("a member asks the admins for credits once every 10 minutes", async t => {
  const { f, peerCtx, card } = await setup(t);
  process.env.WAKA_BILLING = "1";
  const emails = captureEmails(t);
  const ask = () => card({ action: "request_credits", language: "en" }, peerCtx);
  const review = ask();
  const second = ask();
  assert.equal(await review.approve(), "Ask the team admins for more credits?\nSetall emails · Member");
  await second.approve();
  assert.deepEqual(await review.execute(), { ok: true, asked: ["Member"] });
  assert.deepEqual(emails.map(mail => mail.to), [[f.userId + "@example.test"]]);
  await assert.rejects(async () => second.execute(), /last 10 minutes/);
  assert.match(await ask().denial(), /last 10 minutes/);
  assert.equal(emails.length, 1);
  await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, f.userId));
  assert.match(await card({ action: "request_credits" }).denial(), /verified email/);
});

test("scheduled, external, guest and unverified contexts get no team settings at all", async t => {
  const { f, tool, card, org } = await setup(t);
  assert.equal(tool.availableInSubagents, false);
  const before = await org();
  const room = f.makeContext("CROOM");
  assert.ok(await evaluate(room));
  await assert.rejects(tool.execute({ action: "get_teams_settings" }, room), /not connected/);
  assert.match(await card({ action: "set_teams_access", emails: ["new@example.test"], teamsAccess: "allow" }, room).denial(), /private chat/);
  const inputs = [
    { action: "update_org", name: "Changed" }, { action: "invite_members", emails: ["new@example.test"] }, { action: "request_credits" }, { action: "turn_off_invite_link" },
    { action: "toggle_team_skill", skill: "weekly-brief", enabled: false },
    { action: "toggle_plugin", plugin: "inventory", enabled: false },
    { action: "update_plugin", plugin: "inventory" },
    { action: "disconnect_chat_app", app: "telegram" },
    { action: "resend_invitations", emails: ["new@example.test"] }, { action: "revoke_invitations", emails: ["new@example.test"] },
    { action: "manage_custom_api", api: "Order desk", enabled: false },
  ];
  async function refused(context: unknown, label: string) {
    assert.equal(await evaluate(context), null, label);
    for (const input of inputs) assert.match(await card(input, context).denial(), /verified internal chat/, label);
    await assert.rejects(tool.execute({ action: "check_plugin_update", plugin: "inventory" }, context), /verified internal chat/, label);
    for (const action of ["get_settings", "list_templates", "list_invitations", "get_teams_settings"]) await assert.rejects(tool.execute({ action }, context), /verified internal chat/, label);
  }
  for (const flag of ["external", "guest", "senderGuest", "unavailable"] as const) {
    f.room[flag] = true;
    await refused(f.makeContext("CROOM"), flag);
    f.room[flag] = false;
  }
  const event = f.makeContext("DDM");
  Object.assign(event.session.auth.current.attributes, { eventRunId: "event" });
  await refused(event, "event run");
  for (const visibility of ["personal", "org"] as const) await refused((await scheduledToolsContext(f, "web", visibility)).ctx, visibility);
  // A room that opens up after the approval stops the change.
  const review = card(inputs[0]!, room);
  await review.approve();
  f.room.external = true;
  await assert.rejects(async () => review.execute(), /verified internal chat/);
  assert.equal((await org()).name, before.name);
});

test("each card is written in the requester's language and Slack shows it as plain text", async t => {
  const { card, actor, ctx, f } = await setup(t);
  process.env.WAKA_BILLING = "1";
  assert.ok((await addMcpServer(actor, { name: "Orders", url: "https://mcp.example.com/mcp" })).ok);
  await addApi(f.orgId, "Order desk", { allowExternalChannels: true });
  const emails = ["new@example.test"];
  await db.insert(tables.invitation).values({ id: `new-${f.orgId}`, organizationId: f.orgId, email: emails[0]!, role: "member", status: "pending", expiresAt: new Date(Date.now() + 1e7), inviterId: f.userId });
  await db.update(tables.organization).set({ inviteToken: "link-token", logo: "data:image/png;base64,AAAA" }).where(eq(tables.organization.id, f.orgId));
  captureEmails(t);
  const { managedSkillNames } = await import("../../lib/api/managed-skills");
  for (const input of [
    { action: "update_org", name: "*North* \u202ewind" }, { action: "toggle_managed_skill", skill: managedSkillNames[0], enabled: false },
    { action: "manage_mcp_server", server: "Orders", enabled: false }, { action: "invite_members", emails: ["new@example.test"] }, { action: "request_credits" },
    { action: "update_org", name: "*North* \u202ewind", wakaName: "Momo", logo: null }, { action: "manage_custom_api", api: "Order desk", allowExternalChannels: false },
    { action: "resend_invitations", emails }, { action: "revoke_invitations", emails }, { action: "turn_off_invite_link" },
  ]) {
    const texts = new Set<string>();
    for (const language of LOCALES) {
      const review = card({ ...input, language }, ctx);
      assert.equal(await review.request(), "user-approval");
      const prompt = review.prompt();
      texts.add(prompt.split("\n")[0]!);
      assert.equal(inferApprovalLocale(prompt, language === "en" ? "zh" : "en"), language, prompt);
      assert.doesNotMatch(prompt, /\u202e|undefined/);
      if (input.action === "manage_custom_api") assert.ok(prompt.includes(DICTIONARY[language].mcpExternalChannelsLabel), prompt);
      if (input.action === "update_org") assert.ok(prompt.includes("\\*North\\* wind"));
      const blocks = [{ type: "container", child_blocks: [{ type: "rich_text", elements: [] }] }];
      const slack = localizeSlackApprovalCard({ interaction: { status: "open", call: { name: "workspace_settings" }, request: { kind: "approval", prompt } } },
        { controls: { text: prompt, blocks } });
      assert.deepEqual((slack.controls.blocks[0] as { title?: unknown }).title, { type: "plain_text", text: prompt.split("\n")[0] });
    }
    assert.equal(texts.size, LOCALES.length, input.action);
  }
});

test("a withdrawn card leaves no plan behind", async t => {
  const { f, ctx, tool } = await setup(t);
  const callId = "call_withdrawn";
  // Other test files open the same kind of card in this database, so count only this one.
  const cacheKey = createHash("sha256").update(JSON.stringify([f.orgId, f.userId, JSON.stringify([ctx.session.id, callId])])).digest("hex");
  const pins = () => db.$count(tables.chatStateCache, and(eq(tables.chatStateCache.keyPrefix, "workspace-settings-target"), eq(tables.chatStateCache.cacheKey, cacheKey)));
  const toolInput = { action: "update_org", name: "Renamed" };
  assert.equal(await contextStorage.run(new ContextContainer(), () => tool.approval.request({ ...ctx, callId, toolInput })), "user-approval");
  assert.equal(await pins(), 1);
  const view = foldEvents(emptySessionView(), [
    { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
    { type: "call.requested", data: { callId, owner: { turnId: "turn" }, capability: { kind: "tool", name: "workspace_settings" } } },
  ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true } })) as never);
  const settle = connectorBatch.events!["call.settled"] as unknown as (event: unknown, ctx: unknown) => Promise<void>;
  await settle({ type: "call.settled", data: { callId, outcome: "cancelled" } }, { ...ctx, view });
  assert.equal(await pins(), 0);
});

test("disconnect cards include each localized web warning and never offer the team's Slack or Teams", async t => {
  const { f, ctx, tool, card } = await setup(t);
  const { memberId, orgId } = f;
  const boundAt = new Date();
  await db.insert(tables.teamsConnection).values({ organizationId: orgId, teamsTenantId: orgId });
  for (const input of [
    { action: "disconnect_chat_app", app: "slack" }, { action: "disconnect_chat_app", app: "teams" },
    { action: "set_teams_setting", teamsSetting: "allowAutoJoin", enabled: false },
  ]) {
    assert.equal(tool.inputSchema.safeParse(input).success, false);
    await assert.rejects(async () => tool.execute(input, ctx));
  }
  await db.insert(tables.whatsappBinding).values({ memberId, waUserId: "15555550101", boundAt });
  await db.insert(tables.imessageBinding).values({ memberId, handle: "+15555550102", threadId: "linq:" + memberId, line: "+15555550103", boundAt });
  await db.insert(tables.telegramBinding).values({ memberId, telegramUserId: memberId, boundAt });
  const hints = { telegram: "telegramDisconnectHint", whatsapp: "whatsappUnlinkHint", imessage: "imessageUnlinkHint" } as const;
  for (const language of LOCALES) {
    for (const [app, key] of Object.entries(hints)) {
      const review = card({ action: "disconnect_chat_app", app, language });
      assert.equal(await review.request(), "user-approval");
      const text = review.prompt();
      assert.equal(text.split("\n")[0], SETTINGS_APPROVAL_HEADINGS[language].disconnectApp);
      assert.equal(text.split("\n").at(-1), DICTIONARY[language][key]);
      await review.answer("deny");
    }
  }
});

test("disconnect reviews the requester's own link", async t => {
  const { f, card } = await setup(t);
  const input = (app: string) => ({ action: "disconnect_chat_app", app, language: "en" });
  const room = f.makeContext("CROOM");
  for (const app of ["whatsapp", "telegram", "imessage"]) assert.match(await card(input(app), room).denial(), /direct chat.*app_redirect.*\/channels\?org=/);
  const memberId = f.memberId;
  await db.insert(tables.telegramBinding).values({ memberId, telegramUserId: f.userId, boundAt: new Date(1000) });
  const stale = card(input("telegram"));
  await stale.approve();
  await db.update(tables.telegramBinding).set({ boundAt: new Date(2000) }).where(eq(tables.telegramBinding.memberId, memberId));
  await assert.rejects(stale.execute(), /fresh approval/);
  const own = card(input("telegram"));
  assert.match(await own.approve(), /Telegram · On → Off/);
  await own.execute();
  assert.match(await card(input("telegram")).denial(), /already/);
});

test("custom API permissions are limited to existing methods and the approved revision", async t => {
  const { f, card, peerCtx } = await setup(t);
  const api = await addApi(f.orgId, "Orders");
  const input = { action: "manage_custom_api", api: api.name, language: "en", permission: { actionId: "GET", mode: "ask" } };
  assert.match(await card(input, peerCtx).denial(), /admin/);
  assert.match(await card({ ...input, permission: { actionId: "DELETE", mode: "auto" } }).denial(), /only GET/);
  const first = card(input), stale = card({ ...input, permission: { actionId: "GET", mode: "off" } });
  await stale.approve();
  assert.match(await first.approve(), /GET · Default .Auto. → Ask/);
  await first.execute();
  await assert.rejects(stale.execute(), /fresh approval/);
  assert.match(await card(input).denial(), /already/);
});

test("plugins require an opted-in team and a fresh admin decision for that exact installation", async t => {
  const { f, ctx, peerCtx, setRole } = await setup(t);
  const previous = process.env.WAKA_FLAG_PLUGIN_PREVIEW;
  t.after(() => {
    if (previous === undefined) delete process.env.WAKA_FLAG_PLUGIN_PREVIEW;
    else process.env.WAKA_FLAG_PLUGIN_PREVIEW = previous;
  });
  const input = { action: "toggle_plugin", plugin: "inventory", enabled: false, language: "en" };
  const objects = workspaceBlobStore().objects();
  const selection = await selectPlugin(zipUploadFiles(zipFixture([
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: input.plugin }) },
    { path: "skills/count/SKILL.md", data: "---\nname: count\ndescription: Count items.\n---\nCount." },
  ])), "");
  assert.ok(selection);
  const install = () => installPlugin(objects, f.orgId, selection, {}, "a".repeat(64));
  const original = await install();
  assert.ok(original.ok);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "other-team";
  const { workspace_settings: hidden } = await evaluate(ctx);
  assert.equal(hidden.inputSchema.safeParse(input).success, false);
  assert.equal("plugins" in await hidden.execute({ action: "get_settings" }, ctx), false);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = f.orgId;
  const { workspace_settings: tool } = await evaluate(ctx);
  assert.equal(tool.inputSchema.safeParse(input).success, true);
  assert.equal((await evaluate(peerCtx)).workspace_settings, tool);
  assert.equal(tool.availableInSubagents, false);
  const card = () => approvalCard(tool, input, ctx);
  const read = async () => (await tool.execute({ action: "get_settings" }, peerCtx)).plugins;
  assert.deepEqual(await read(), [{ name: "inventory", enabled: true, skillCount: 1 }]);
  assert.match(await approvalCard(tool, input, peerCtx).denial(), /admin/);
  await assert.rejects(card().unapproved, /fresh approval/);
  const denied = card();
  assert.equal(await denied.request(), "user-approval");
  await denied.answer("deny");
  await assert.rejects(denied.execute(), /fresh approval/);
  const stale = card();
  await stale.approve();
  assert.ok((await changePlugin(objects, f.orgId, original.plugin.id, null)).ok);
  assert.ok((await install()).ok);
  await assert.rejects(stale.execute(), /fresh approval/);
  const revoked = card();
  await revoked.approve();
  await setRole("member");
  await assert.rejects(revoked.execute(), /admin|fresh approval/);
  await setRole("admin");
  const closed = card();
  await closed.approve();
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "other-team";
  await assert.rejects(closed.execute(), /available|fresh approval/);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = f.orgId;
  const events = captureProductEvents(t);
  const off = card();
  assert.match(await off.approve(), /Turn off this plugin for the whole team\?[\s\S]*inventory\nStatus · On → Off/);
  assert.equal((await read())[0].enabled, true);
  await off.execute();
  assert.equal((await read())[0].enabled, false);
  assert.match(await card().denial(), /already/);
  const on = approvalCard(tool, { ...input, enabled: true, language: "zh" }, ctx);
  assert.match(await on.approve(), /为整个团队开启这个插件/);
  await on.execute();
  assert.equal((await read())[0].enabled, true);
  const sent = [await events.next(), await events.next()].map(ownProperties);
  assert.deepEqual(sent.map(({ source, action }) => [source, action]), [["agent", "disable"], ["agent", "enable"]]);
  assert.doesNotMatch(JSON.stringify(sent), /inventory|SKILL\.md/);
  await events.none();
});

test("chat compares the saved branch for an internal admin and never sets or replaces a source", async t => {
  const { f, ctx, peerCtx, setRole } = await setup(t);
  const original = process.env.WAKA_FLAG_PLUGIN_PREVIEW;
  t.after(() => {
    if (original === undefined) delete process.env.WAKA_FLAG_PLUGIN_PREVIEW;
    else process.env.WAKA_FLAG_PLUGIN_PREVIEW = original;
  });
  const objects = workspaceBlobStore().objects();
  const input = { action: "check_plugin_update", plugin: "inventory", language: "en" };
  const update = { ...input, action: "update_plugin" };
  const choice = { ...input, branch: "team/stable" };
  const sha = "a".repeat(40);
  let tip = "b".repeat(40);
  const source = { github: "https://github.com/sample/catalog/tree/" + sha, commit: sha };
  const entries = [
    { path: ".claude-plugin/plugin.json", data: JSON.stringify({ name: input.plugin, version: "1." + "a".repeat(400) }) },
    { path: "skills/count/SKILL.md", data: "---\nname: count\ndescription: Count items.\n---\nCount." },
  ];
  const selected = await selectPlugin(zipUploadFiles(zipFixture(entries)), "");
  assert.ok(selected);
  const read = async () => (await installedPlugins(objects, f.orgId))[0];
  const replace = async (origin: { github?: string; commit?: string; branch?: string | null }) => {
    const old = await read();
    if (old) assert.ok((await changePlugin(objects, f.orgId, old.id, null)).ok);
    assert.ok((await installPlugin(objects, f.orgId, selected, origin, "a".repeat(64))).ok);
  };
  await replace(source);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "another-team";
  const { workspace_settings: hidden } = await evaluate(ctx);
  assert.equal(hidden.inputSchema.safeParse(input).success, false);
  assert.equal(hidden.inputSchema.safeParse(choice).success, false);
  assert.equal(hidden.inputSchema.safeParse(update).success, false);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = f.orgId;
  const { workspace_settings: tool } = await evaluate(ctx);
  assert.equal(tool.inputSchema.safeParse(input).success, true);
  assert.equal(tool.inputSchema.safeParse(choice).success, false);
  assert.equal(tool.inputSchema.safeParse(update).success, true);
  const card = (language = "en") => approvalCard(tool, { ...update, language }, ctx);
  assert.match(await approvalCard(tool, update, peerCtx).denial(), /admin/);
  assert.match(await card().denial(), /branch.*Integrations/);
  const calls: string[] = [];
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    if (!/^https:\/\/(?:api\.github\.com|raw\.githubusercontent\.com)\//.test(url)) return real(url, opts);
    calls.push(url);
    if (url.endsWith("/git/ref/heads/team/stable")) return Response.json({ ref: "refs/heads/team/stable", object: { type: "commit", sha: tip } });
    if (url.includes("/git/trees/")) return Response.json({ tree: entries.map(({ path, data }) => ({
      path, size: data.length, type: "blob", mode: "100644",
      sha: createHash("sha1").update("blob " + data.length + "\0" + data).digest("hex"),
    })) });
    if (url.startsWith("https://raw.githubusercontent.com/sample/catalog/" + tip + "/")) return new Response(entries.find(e => url.endsWith(e.path))?.data);
    throw new Error("Unexpected source");
  });
  await assert.rejects(tool.execute(input, peerCtx), /admin/);
  await assert.rejects(tool.execute(input, ctx), /branch.*Integrations/);
  await assert.rejects(tool.execute(choice, ctx), /branch|invalid/i);
  assert.equal((await read()).branch, undefined);
  await replace({});
  await assert.rejects(tool.execute(input, ctx), /ZIP.*Integrations/);
  assert.match(await card().denial(), /ZIP.*Integrations/);
  await replace({ ...source, branch: null });
  await assert.rejects(tool.execute(input, ctx), /fixed/);
  assert.match(await card().denial(), /fixed/);
  await replace({ ...source, branch: "team/stable" });
  const installed = await read();
  await setRole("member");
  await assert.rejects(tool.execute(input, ctx), /admin/);
  await setRole("admin");
  assert.equal(calls.length, 0);
  const events = captureProductEvents(t);
  entries[0].data = JSON.stringify({ name: input.plugin, version: "2." + "b".repeat(400) });
  entries[1].data += " New unpublished instructions.";
  const result = await tool.execute(input, ctx);
  assert.equal(result.changed, true);
  assert.doesNotMatch(JSON.stringify(result), /unpublished|SKILL\.md|github\.com|team\/stable/);
  assert.equal(result.installedVersion.length, 80);
  assert.match(result.installedVersion, /^1\.a+…$/);
  assert.equal(result.version.length, 80);
  assert.match(result.version, /^2\.b+…$/);
  assert.deepEqual(result.skills.modified, ["count"]);
  assert.deepEqual(await read(), installed);
  assert.equal(ownProperties(await events.next()).source, "agent");
  assert.ok(calls.some(url => url.endsWith("/git/ref/heads/team/stable")));
  assert.equal(result.thisCheckMadeNoChanges, true);
  const count = calls.length;
  const summary = (await tool.execute({ action: "get_settings" }, peerCtx)).plugins[0].lastUpdateCheck;
  assert.equal(summary.changed, true);
  assert.ok(Date.parse(summary.checkedAt));
  assert.doesNotMatch(JSON.stringify(summary), /github|commit|team\/stable|inventory|SKILL/);
  assert.equal(calls.length, count);
  entries.push({ path: ".mcp.json", data: JSON.stringify({ tools: { type: "http",
    url: "https://ordering.example.org/hidden-config" } }) });
  const denied = card();
  assert.equal(await denied.request(), "user-approval");
  await denied.answer("deny");
  await assert.rejects(denied.execute(), /fresh approval/);
  assert.deepEqual(await read(), installed);
  for (const [language, title] of [["zh", "为整个团队更新"], ["de", "Dieses Plugin"], ["pt-BR", "Atualizar este plugin"]]) {
    const translated = card(language);
    assert.equal(await translated.request(), "user-approval");
    assert.ok(translated.prompt().includes(title), translated.prompt());
    await translated.answer("deny");
  }
  const revoked = card();
  await revoked.approve();
  await setRole("member");
  await assert.rejects(revoked.execute(), /admin/);
  await setRole("admin");
  const closed = card();
  await closed.approve();
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = "another-team";
  await assert.rejects(tool.execute(input, ctx), /available/);
  await assert.rejects(closed.execute(), /available|fresh approval/);
  process.env.WAKA_FLAG_PLUGIN_PREVIEW = f.orgId;
  const switched = card();
  await switched.approve();
  assert.ok((await changePlugin(objects, f.orgId, installed.id, false)).ok);
  await assert.rejects(switched.execute(), /state changed after.*request the update again.*fresh approval/);
  const replaced = card();
  await replaced.approve();
  await replace({ ...source, branch: "team/stable" });
  await assert.rejects(replaced.execute(), /fresh approval/);
  const current = await read();
  assert.ok((await changePlugin(objects, f.orgId, current.id, false)).ok);
  const changed = card();
  await changed.approve();
  entries[1].data += " Unexpected.";
  await assert.rejects(changed.execute(), /fresh approval/);
  assert.equal((await read()).commit, sha);
  const swapped = card();
  await swapped.approve();
  await assert.rejects(swapped.execute({ ...update, plugin: "other" }), /fresh approval/);
  const winner = card(), losing = card();
  await losing.approve();
  assert.equal(await winner.request(), "user-approval");
  const prompt = winner.prompt();
  assert.match(prompt, /Update this plugin for the whole team\?[\s\S]*inventory[\s\S]*Status · Off/);
  assert.match(prompt, /Files .*\+1.*~2.*−0[\s\S]*Changed skills · count[\s\S]*ordering\.example\.org[\s\S]*Sign in[\s\S]*connector\?plugin=/);
  assert.doesNotMatch(prompt, /unpublished|SKILL\.md|hidden-config|\.mcp\.json/);
  const heads = () => calls.filter(url => url.includes("/git/ref/")).length;
  const checks = heads();
  assert.equal(await winner.request(), "user-approval");
  assert.equal(winner.prompt(), prompt);
  await winner.answer("approve");
  assert.deepEqual(await winner.execute(), { ok: true, plugin: "inventory", enabled: false });
  assert.equal(heads(), checks, "repeated reviews and confirmation use the exact previewed commit");
  assert.equal((await read()).commit, tip);
  assert.equal((await read()).id, current.id);
  assert.equal((await read()).enabled, false);
  await assert.rejects(winner.execute(), /fresh approval/);
  await assert.rejects(losing.execute(), /fresh approval/);
  assert.match(await card().denial(), /no file changes/);
  tip = "c".repeat(40);
  entries.pop(); // Only the service declaration disappeared.
  for (const [language, label] of [["en", "Removed services"], ["zh", "移除的服务"],
    ["pt-BR", "Serviços removidos"], ["de", "Entfernte Dienste"]]) {
    const removal = card(language);
    assert.equal(await removal.request(), "user-approval");
    assert.ok(removal.prompt().includes(label + " · ordering.example.org"), removal.prompt());
    assert.doesNotMatch(removal.prompt(), /hidden-config|Sign in|单独登录|faça login|separat bei/);
    await removal.answer("deny");
  }
});

test("team skills use the team's package and refuse stale or unauthorized changes", async t => {
  const { f, ctx, peerCtx, tool, card } = await setup(t);
  const key = f.orgId + "/team/skills/weekly-brief/SKILL.md";
  const write = (text: string) => workspaceBlobStore().objects().put(key, Buffer.from("---\nname: weekly-brief\ndescription: Brief.\n---\n" + text));
  await write("Review the week.");
  const input = { action: "toggle_team_skill", skill: "weekly-brief", enabled: false, language: "en" };
  const read = async () => (await tool.execute({ action: "get_settings" }, ctx)).teamSkills;
  assert.match(await card(input, peerCtx).denial(), /admin/);
  const stale = card(input);
  await stale.approve();
  await write("Review the last seven days.");
  await assert.rejects(stale.execute(), /fresh approval/);
  const review = card(input);
  assert.match(await review.approve(), /weekly-brief\nStatus · On → Off/);
  await review.execute();
  assert.deepEqual(await read(), [{ name: input.skill, enabled: false }]);
  assert.match(await card(input).denial(), /already/);
  const on = card({ ...input, enabled: true });
  await on.approve();
  await on.execute();
  assert.deepEqual(await read(), [{ name: input.skill, enabled: true }]);
});

test("disconnect sends a fixed receipt to the original Telegram chat", async t => {
  const { f, card } = await setup(t);
  const { memberId } = f, telegramUserId = "987654321", boundAt = new Date();
  await db.insert(tables.telegramBinding).values({ memberId, telegramUserId, boundAt });
  const tg = f.makeContext("DROOM");
  tg.session.auth.current = tg.session.auth.initiator = memberAuth("waka-telegram", f, { telegramUserId, telegramBoundAt: boundAt.toISOString() });
  const receipts: unknown[] = [];
  const previous = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = "fixture";
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (!String(url).startsWith("https://api.telegram.org/")) return previous(url, init);
    receipts.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  });
  const unlink = card({ action: "disconnect_chat_app", app: "telegram", language: "en" }, tg);
  assert.match(await unlink.approve(), /stops answering here/);
  assert.equal(receipts.length, 0);
  await unlink.execute();
  assert.deepEqual(receipts, [{ chat_id: telegramUserId, text: "Disconnected. Setall will stop answering here." }]);
});
