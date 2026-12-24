import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { startFakeMcpServer } from "@waka/connector-client/testing";
import { db, requireRow, sealChannelSecret, tables } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { emptySessionView, foldEvents } from "eve/events";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { disabledManagedSkills } from "../../lib/api/managed-skills";
import { addMcpServer, editMcpServer } from "../../lib/api/mcp-servers";
import { inferApprovalLocale } from "../../lib/approval-copy";
import { resetAuthForTests } from "../../lib/auth/auth";
import { DICTIONARY } from "../../lib/i18n";
import { LOCALES } from "../../lib/locale";
import connectorBatch from "../hooks/connector-batch";
import workspaceSettings from "../tools/workspace_settings";
import { approvalCard } from "./approval-fixture";
import { localizeSlackApprovalCard } from "./approval-ux";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { captureSlackDms, slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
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
  await assert.rejects(review.unapproved, /requires approval/);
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
  assert.deepEqual(settings.systemRoutines.map((item: { routine: string; enabled: boolean }) => [item.routine, item.enabled]), [["heartbeat", false], ["workflow_discovery", false]]);

  const cover = card({ action: "update_org", coverOutOfOffice: true, language: "en" });
  assert.equal(await cover.approve(), "Change settings for the whole team?\nCover for out-of-office teammates · Off → On");
  assert.equal((await org()).coverOutOfOffice, false);
  assert.equal((await cover.execute()).coverOutOfOffice, true);
  assert.equal((await org()).coverOutOfOffice, true);

  const start = { action: "toggle_system_routine", routine: "heartbeat", enabled: true };
  const review = card({ ...start, language: "de" });
  assert.match(await review.approve(), /Heartbeat · Deaktiviert → Aktiviert$/);
  assert.deepEqual(await review.execute(), { ok: true, routine: "heartbeat", enabled: true });
  const rows = await db.query.proactiveRoutineState.findMany({ where: { organizationId: f.orgId }, orderBy: { kind: "asc" } });
  assert.deepEqual(rows.map(row => [row.kind, row.status]), [["heartbeat", "active"]]);
  const sent = [await events.next(), await events.next()].map(ownProperties);
  assert.deepEqual(sent.map(item => [item.source, item.enabled ?? item.action]), [["agent", true], ["agent", "resume"]]);

  assert.notEqual(await card(start, ctx).request(), "user-approval", "already on");
  assert.notEqual(await card({ ...start, enabled: false }, peerCtx).request(), "user-approval", "members cannot change it");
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
    { action: "revoke_invitations", emails: ["new@example.test"] }, { action: "turn_off_invite_link" }, { action: "toggle_slack_team_accounts", enabled: false },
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
    [{ action: "remove_member" }, /./], [{ action: "revoke_invitations" }, /valid email/], [{ action: "toggle_slack_team_accounts" }, /should be on/],
    [{ action: "turn_off_invite_link", enabled: true }, /does not take enabled/], [{ action: "reply_without_mention", enabled: true }, /./],
  ] as const) assert.match(await card(input).denial(), reason, JSON.stringify(input));
});

test("Waka's name and the team picture change from chat, and null restores the default", async t => {
  const { ctx, peerCtx, f, tool, org, card } = await setup(t);
  const small = png(3_000), chat = withFiles(ctx, { "/workspace/logo.png": small, "/workspace/huge.png": png(160_000), "/workspace/notes.txt": Buffer.from("not a picture") });
  const settings = () => tool.execute({ action: "get_settings" }, ctx);
  assert.deepEqual([(await settings()).wakaName, (await settings()).hasPicture], ["Waka", false]);
  const input = { action: "update_org", wakaName: "  Momo  desk ", logo: "/workspace/logo.png", language: "en" };
  const review = card(input, chat);
  assert.equal(await review.approve(), "Change settings for the whole team?\nWaka's name · Waka → Momo desk\nTeam picture · Not set → logo.png");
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
  assert.equal(await restore.approve(), "Change settings for the whole team?\nWaka's name · Momo desk → Waka\nTeam picture · Current version → Not set");
  await restore.execute();
  assert.deepEqual([(await org()).wakaName, (await org()).logo], [null, null]);
  assert.match(await card({ action: "update_org", wakaName: "Waka" }).denial(), /differs/, "the default name is stored as no name");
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
  for (const channel of ["CROOM", "GROOM"]) await assert.rejects(tool.execute({ action: "list_invitations" }, f.makeContext(channel)), /only in a direct chat/);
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
  const close = manage({ api: "Orders", enabled: true, closeExternalAccess: true });
  assert.equal(await close.approve(), "Change this custom API for the whole team?\nName · Orders\nStatus · Off → On\nAllow in external channels · On → Off");
  assert.deepEqual(await close.execute(), { ok: true, api: "Orders", enabled: true, openToExternalChannels: false });
  assert.deepEqual([(await row()).enabled, (await row()).allowExternalChannels], [true, false]);
  const { source, external_access, kind } = ownProperties(await events.next());
  assert.deepEqual([source, external_access, kind], ["agent", false, "custom_api"]);

  for (const [input, reason] of [
    [{ api: "Nope", enabled: false }, /No custom API named/], [{ api: undefined, enabled: false }, /Name the custom API/], [{ api: "Orders", newName: "reports" }, /already taken/],
    [{ api: "Orders", newName: "x".repeat(61) }, /1–60 characters/], [{ api: "Orders", closeExternalAccess: true }, /Nothing changed/], [{ api: "Orders", closeExternalAccess: false }, /Nothing changed/],
    [{ api: "Draft", newName: "Ready" }, /key is not entered/], [{ api: "Orders", baseUrl: "https://x.test" }, /./], [{ api: "Orders", allowExternalChannels: true }, /./],
  ] as const) assert.match(await manage(input).denial(), reason, JSON.stringify(input));
  assert.match(await manage({ api: "Orders", enabled: false }, peerCtx).denial(), /Only a team admin/);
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
  const input = { action: "manage_mcp_server", server: "Orders", closeExternalAccess: true, language: "en" };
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

test("an admin changes this channel's model and replies inside it, or replies everywhere, without other channels' names", async t => {
  const { f, peerCtx, card, setRole, ctx } = await setup(t);
  const inRoom = f.makeContext("CROOM");
  const connection = () => db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }).then(requireRow);
  const own = async (channel: string) => (await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId, slackChannelId: channel } }));
  const update = (input: Record<string, unknown>, context: unknown = inRoom) => card({ action: "update_this_slack_channel", language: "en", ...input }, context);
  const here = { replyWithoutMention: true };

  const review = update(here);
  assert.match(await review.approve(), /^Change settings for this channel\?\nReply without an @mention in this channel · Off → On\n.*uses credits/);
  assert.equal(await own("CROOM"), undefined, "nothing changes before approval");
  assert.deepEqual(await review.execute(), { ok: true, scope: "this channel", replyWithoutMention: true });
  assert.equal((await own("CROOM"))?.replyWithoutMention, true);
  assert.equal((await connection()).replyWithoutMention, false);
  assert.match(await update(here).denial(), /already the setting/);

  const model = update({ defaultModel: "anthropic/claude-opus-5.6" });
  const text = await model.approve();
  assert.match(text, /^Change settings for this channel\?\nDefault model · .+ → Claude Opus 5\.6$/);
  assert.doesNotMatch(text, /CROOM|partners/);
  assert.deepEqual(await model.execute(), { ok: true, scope: "this channel", defaultModel: "anthropic/claude-opus-5.6" });
  assert.deepEqual([(await own("CROOM"))?.defaultModel, (await own("CROOM"))?.replyWithoutMention], ["anthropic/claude-opus-5.6", true], "the other setting stays");
  const denied = update({ defaultModel: null });
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  const both = update({ defaultModel: null, replyWithoutMention: false });
  assert.match(await both.approve(), /Default model · Claude Opus 5\.6 → .+\nReply without an @mention in this channel · On → Off$/);
  await both.execute();
  assert.deepEqual([(await own("CROOM"))?.defaultModel, (await own("CROOM"))?.replyWithoutMention], [null, null], "the channel follows the team again");
  assert.match(await update({ defaultModel: null }).denial(), /already the setting/);
  assert.match(await update({ defaultModel: "vendor/unknown" }).denial(), /not available/);

  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackTeamId: (await connection()).slackTeamId, slackChannelId: "CPRIVATE", replyWithoutMention: false });
  const all = update({ replyWithoutMentionInAllChannels: true });
  const everywhere = await all.approve();
  assert.match(everywhere, /^Change settings for the whole team\?\n.*in all internal channels · Off → On\n.*\nChannels that keep their own setting · 1$/);
  assert.doesNotMatch(everywhere, /CPRIVATE|CROOM|partners/);
  assert.deepEqual(await all.execute(), { ok: true, scope: "all internal channels", replyWithoutMention: true });
  assert.deepEqual([(await connection()).replyWithoutMention, (await own("CPRIVATE"))?.replyWithoutMention], [true, false]);

  // This channel can be an exception itself. The switch leaves it alone, so the card and the result must say so.
  const inException = f.makeContext("CPRIVATE"), setAll = (on: boolean, context: unknown) => update({ replyWithoutMentionInAllChannels: on }, context);
  await db.update(tables.slackChannelPolicy).set({ replyWithoutMention: true }).where(eq(tables.slackChannelPolicy.slackChannelId, "CROOM"));
  const off = setAll(false, inRoom);
  assert.match(await off.approve(), /This channel keeps its own setting · No @mention needed$/);
  assert.match((await off.execute() as { note: string }).note, /own setting, on, which stays/);
  const on = setAll(true, inException);
  assert.match(await on.approve(), /This channel keeps its own setting · Needs an @mention$/);
  assert.match((await on.execute() as { note: string }).note, /own setting, off, which stays/);
  assert.match(await setAll(true, inException).denial(), /already the setting.*own setting, off, which stays/);

  // Waka never reads new posts in a group direct message, so only the switch for all channels works there.
  const inGroup = f.makeContext("GDM");
  for (const input of [here, { defaultModel: null }]) assert.match(await update(input, inGroup).denial(), /group direct message .*always needs an @mention/);
  assert.doesNotMatch(await setAll(false, inGroup).approve(), /This channel/);

  // An approval does not outlive a change someone made on the page.
  const stale = update({ defaultModel: "anthropic/claude-opus-5.6" });
  await stale.approve();
  await db.update(tables.slackChannelPolicy).set({ defaultModel: "anthropic/claude-haiku-5.5" }).where(eq(tables.slackChannelPolicy.slackChannelId, "CROOM"));
  await assert.rejects(async () => stale.execute(), /changed in the meantime/);

  // A direct chat has no channel of its own. The admin names one with the other tool.
  for (const chat of [ctx, f.makeContext("DADMIN")]) assert.match(await update(here, chat).denial(), /use update_slack_channel_settings/);
  for (const input of [{}, { ...here, replyWithoutMentionInAllChannels: true }]) assert.match(await update(input).denial(), /Pass defaultModel or replyWithoutMention/);
  Object.assign(process.env, { WAKA_MODEL: "local-model", WAKA_MODEL_BASE_URL: "http://localhost:1234/v1" });
  assert.match(await update({ defaultModel: null }).denial(), /single model/);
  Object.assign(process.env, { WAKA_MODEL: "", WAKA_MODEL_BASE_URL: "" });
  await setRole("member");
  for (const input of [here, { defaultModel: null }]) assert.match(await update(input).denial(), /Only a team admin/);
  assert.notEqual(await update(here, peerCtx).request(), "user-approval");
  await setRole("admin");
  f.room.external = true;
  assert.equal(await evaluate(f.makeContext("CROOM")), null, "a shared channel gets no team settings");
});

test("team accounts in Slack channels are switched in the words of the page", async t => {
  const { f, card, setRole, peerCtx } = await setup(t);
  const events = captureProductEvents(t);
  const stored = async () => (await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }))?.allowTeamAccountsInChannels;
  const before = await stored(), room = f.makeContext("CROOM");
  assert.equal(before, true);
  const toggle = (enabled: boolean, context: unknown = room, language = "en") => card({ action: "toggle_slack_team_accounts", enabled, language }, context);
  assert.match(await toggle(true).denial(), /already on/);
  const denied = toggle(false);
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(async () => denied.execute(), /fresh approval/);
  const review = toggle(false), stale = toggle(false);
  await stale.approve();
  assert.equal(await review.approve(), "Change settings for the whole team?\nTeam accounts in Slack channels · On → Off (personal accounts only)");
  assert.equal(await stored(), true);
  assert.deepEqual(await review.execute(), { ok: true, teamAccountsInSlackChannels: false });
  assert.equal(await stored(), false);
  const { source, policy_kind, enabled } = ownProperties(await events.next());
  assert.deepEqual([source, policy_kind, enabled], ["agent", "team_accounts", false]);
  await assert.rejects(async () => stale.execute(), /already off/);
  for (const language of LOCALES) {
    const on = toggle(true, room, language), page = DICTIONARY[language];
    assert.equal(await on.request(), "user-approval");
    assert.ok(on.prompt().endsWith(`${page.slackTeamAccounts} · ${page.slackPersonalAccounts} → ${page.slackTeamAccountsOn}`), on.prompt());
  }
  assert.match(await toggle(true, peerCtx).denial(), /Only a team admin/);
  await setRole("member");
  assert.match(await toggle(true).denial(), /Only a team admin/);
  await setRole("admin");
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, f.orgId));
  assert.match(await toggle(true, peerCtx).denial(), /Only a team admin/);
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
  assert.equal(await review.approve(), "Ask the team admins for more credits?\nWaka emails · Member");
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
    { action: "disconnect_chat_app", app: "slack" },
    { action: "set_teams_setting", teamsSetting: "allowAutoJoin", enabled: false },
    { action: "resend_invitations", emails: ["new@example.test"] }, { action: "revoke_invitations", emails: ["new@example.test"] },
    { action: "manage_custom_api", api: "Order desk", enabled: false }, { action: "update_this_slack_channel", defaultModel: null }, { action: "toggle_slack_team_accounts", enabled: false },
  ];
  async function refused(context: unknown, label: string) {
    assert.equal(await evaluate(context), null, label);
    for (const input of inputs) assert.match(await card(input, context).denial(), /verified internal chat/, label);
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
    { action: "update_org", name: "*North* \u202ewind", wakaName: "Momo", logo: null }, { action: "manage_custom_api", api: "Order desk", closeExternalAccess: true },
    { action: "resend_invitations", emails }, { action: "revoke_invitations", emails }, { action: "turn_off_invite_link" }, { action: "toggle_slack_team_accounts", enabled: false },
    { action: "update_this_slack_channel", replyWithoutMention: true, defaultModel: "anthropic/claude-opus-5.6" }, { action: "update_this_slack_channel", replyWithoutMentionInAllChannels: true },
  ]) {
    const texts = new Set<string>();
    for (const language of LOCALES) {
      const review = card({ ...input, language }, input.action === "update_this_slack_channel" ? f.makeContext("CROOM") : ctx);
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
  const { ctx, tool } = await setup(t);
  const pins = () => db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, "workspace-settings-target"));
  const before = await pins();
  const callId = "call_withdrawn";
  assert.equal(await tool.approval.request({ ...ctx, callId, toolInput: { action: "update_org", name: "Renamed" } }), "user-approval");
  assert.equal(await pins(), before + 1);
  const view = foldEvents(emptySessionView(), [
    { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
    { type: "call.requested", data: { callId, owner: { turnId: "turn" }, capability: { kind: "tool", name: "workspace_settings" } } },
  ].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date(line * 1000).toISOString(), endOfLine: true } })) as never);
  const settle = connectorBatch.events!["call.settled"] as unknown as (event: unknown, ctx: unknown) => Promise<void>;
  await settle({ type: "call.settled", data: { callId, outcome: "cancelled" } }, { ...ctx, view });
  assert.equal(await pins(), before);
});

test("disconnect reviews a specific installation or the requester's own link", async t => {
  const { f, card, peerCtx, setRole } = await setup(t);
  const input = (app: string) => ({ action: "disconnect_chat_app", app, language: "en" });
  for (const app of ["slack", "teams"]) assert.match(await card(input(app), peerCtx).denial(), /admin/);
  const room = f.makeContext("CROOM");
  for (const app of ["whatsapp", "telegram", "imessage"]) assert.match(await card(input(app), room).denial(), /direct chat/);
  const revoked = card(input("slack"), room);
  assert.match(await revoked.approve(), /stops answering here/);
  await setRole("member");
  await assert.rejects(revoked.execute(), /admin/);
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

test("disconnect sends a fixed receipt to the original Telegram chat and Slack thread", async t => {
  const { f, card } = await setup(t);
  const posts = captureSlackDms(t);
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
  assert.deepEqual(receipts, [{ chat_id: telegramUserId, text: "Disconnected. Waka will stop answering here." }]);
  const slack = card({ action: "disconnect_chat_app", app: "slack", language: "en" }, f.makeContext("CROOM"));
  await slack.approve();
  await slack.execute();
  assert.deepEqual(posts.map(post => post.slice(0, 2)), [["post", "CROOM"]]);
  assert.equal(await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } }), undefined);
});
