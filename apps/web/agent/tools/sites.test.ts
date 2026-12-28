import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { authenticatedPayload } from "../lib/event-payload";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { testSite } from "../../lib/api/site-fixture";
import { packSite, siteFiles } from "../../lib/api/site-source";
import { approvalCard } from "../lib/approval-fixture";
import { slackWorkspace } from "../lib/slack-room-fixture";
import { teamsWorkspace } from "../lib/teams-room-fixture";
import skill, { siteSkill } from "../skills/site-with-login";
import sites, { publishSiteTool, siteDataTool, siteDomainTool, sitePreviewTool } from "./sites";
import { manageDocTool, readDocTool } from "./docs";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
after(() => db.$client.end());

test("Site tools and skill are opt-in, interactive and internal only", async t => {
  const { orgId, makeContext, room } = await slackWorkspace(t);
  const ctx = makeContext("DDM");
  const tools = dynamicEvaluate(sites), load = dynamicEvaluate(skill);
  delete process.env.WAKA_SITES_ORGS;
  assert.equal(await tools(ctx), null);
  assert.equal(await load(ctx), null);
  Object.assign(process.env, { WAKA_SITES_ORGS: orgId, WAKA_SITES_NEON_ORG_ID: "org", WAKA_SITES_NEON_API_KEY: "fake",
    WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team" });
  assert.equal(await load(ctx), siteSkill);
  assert.deepEqual(Object.keys(await tools(ctx)), ["publish_site", "site_preview", "site_data", "site_domain"]);
  assert.equal(publishSiteTool.availableInSubagents, false);
  assert.equal(sitePreviewTool.availableInSubagents, false);
  assert.equal(siteDataTool.availableInSubagents, false);
  assert.equal(siteDomainTool.availableInSubagents, false);
  const scheduled = { ...ctx, session: { ...ctx.session, schedule: {} } };
  assert.equal(await tools(scheduled), null);
  assert.equal(await load(scheduled), null);
  room.external = true;
  assert.equal(await tools(makeContext("CPUBLIC")), null);
  const event = makeContext("DDM");
  Object.assign(event.session.auth.current.attributes, { eventRunId: "event" });
  assert.equal(await tools(event), null);
  assert.equal(await load(event), null);
});

test("a changed Site source invalidates approval and data changes pin both SQL and count", async t => {
  const { orgId, userId, makeContext, room } = await slackWorkspace(t);
  const site = await testSite(t, orgId, userId);
  const { doc } = await site.publish([site.page, { path: "migrations/002_rows.sql",
    bytes: Buffer.from("CREATE TABLE entries(id int); INSERT INTO entries VALUES (1)") }]);
  const base = makeContext("DDM");
  const principal = base.session.auth.current;
  const written: string[] = [];
  let page = site.page;
  const ctx = { ...base, callId: "publish", approval: { responder: principal }, getSandbox: async () => ({
    run: async () => ({ exitCode: 0 }), readFile: async () => new Response(await packSite(siteFiles([page]))).body,
    writeFiles: async ({ files }: { files: { path: string }[] }) => written.push(...files.map(f => f.path)),
  }) } as unknown as ToolContext;
  const input = { path: "/tmp/site", docId: doc.id, expectedVersion: 1, changes: "Each delivery shows a due date", people: [{ email: "guest@example.org", account: "North" }] };
  const approve = async (tool: typeof publishSiteTool | typeof siteDataTool | ReturnType<typeof manageDocTool>, toolInput: unknown, callId: string) => {
    const policy = tool.approval;
    assert.ok(policy && typeof policy === "object" && policy.prompt && policy.response);
    assert.equal(await policy.request({ ...ctx, callId, toolInput } as never), "user-approval");
    const prompt = policy.prompt({ callId, input: toolInput, toolName: "test" } as never);
    const response = await policy.response({ session: base.session, request: { principal, callId }, response: { principal, decision: "approve" } } as never);
    assert.equal(response.status, "allowed");
    return prompt;
  };
  const prompt = await approve(publishSiteTool, input, "publish");
  assert.match(prompt, /Test Site/);
  assert.match(prompt, /North/);
  assert.match(prompt, /private web chat/);
  assert.match(prompt, /^Update Site\nTest Site\nChanges · Each delivery shows a due date\n/);
  // The heading follows the language of the change, like the buttons.
  assert.match(await approve(publishSiteTool, { ...input, changes: "Cada entrega mostra a data de conclusão" }, "translated"), /^Atualizar Site\nTest Site\nMudanças · /);
  // Nobody can approve an update that does not say what it changes.
  await assert.rejects(approve(publishSiteTool, { ...input, changes: undefined }, "unexplained"), /what people will see change/);
  page = { ...page, bytes: Buffer.from("await requireTeam()") };
  await assert.rejects(async () => publishSiteTool.execute(input, ctx), /changed/);
  assert.equal(site.calls.builds, 1);
  const sql = { docId: doc.id, action: "change" as const, statement: "UPDATE entries SET id=42" };
  assert.match(await approve(siteDataTool, sql, "change"), /UPDATE entries SET id=42[\s\S]*1/);
  await assert.rejects(async () => siteDataTool.execute({ ...sql, statement: "DELETE FROM entries" }, { ...ctx, callId: "change" }), /changed/);
  const query = { docId: doc.id, action: "query" as const, statement: "SELECT id FROM entries" };
  assert.deepEqual(await siteDataTool.execute(query, ctx), { untrusted: true, count: 1, rows: [{ id: 1 }] });
  await approve(siteDataTool, sql, "confirmed");
  await siteDataTool.execute(sql, { ...ctx, callId: "confirmed" });
  assert.deepEqual(await siteDataTool.execute(query, ctx), { untrusted: true, count: 1, rows: [{ id: 42 }] });
  const grant = { people: input.people, action: "add_people" as const, docId: doc.id };
  assert.match(await approve(siteDataTool, grant, "add"), /guest@example.org.*North/);
  await siteDataTool.execute(grant, { ...ctx, callId: "add" });
  assert.equal((await site.member("guest@example.org")).account, "North");
  const revoke = { docId: doc.id, action: "remove_people" as const, emails: ["guest@example.org", "gust@example.org"] };
  assert.match(await approve(siteDataTool, revoke, "remove"), /guest@example.org/);
  assert.deepEqual(await siteDataTool.execute(revoke, { ...ctx, callId: "remove" }),
    { untrusted: true, removed: ["guest@example.org"], notClients: ["gust@example.org"] });
  assert.equal(await site.member("guest@example.org"), undefined);
  await assert.rejects(async () => siteDataTool.execute(grant, { ...ctx, callId: "add" }), /fresh approval/);

  // site_preview creates an isolated preview, pins its source, and supports promote or discard in chat.
  const previewInput = { action: "create" as const, path: "/tmp/site", docId: doc.id, expectedVersion: 1, changes: "Preview due dates" };
  const previewCard = await approve(sitePreviewTool as never, previewInput, "prev-create");
  assert.match(previewCard, /^Deploy Site preview\nTest Site\nChanges · Preview due dates$/);
  const createdPreview = await sitePreviewTool.execute(previewInput, { ...ctx, callId: "prev-create" });
  assert.ok("previewUrl" in createdPreview && createdPreview.previewUrl === "https://waka-prev-" + doc.id + ".vercel.app");
  assert.equal(site.calls.previewBuilds, 1);
  assert.equal(site.calls.builds, 1);
  const discardCard = await approve(sitePreviewTool as never, { action: "discard", docId: doc.id }, "prev-discard");
  assert.match(discardCard, /^Discard Site preview\nTest Site\nChanges · Preview due dates$/);
  assert.deepEqual(await sitePreviewTool.execute({ action: "discard", docId: doc.id }, { ...ctx, callId: "prev-discard" }), { docId: doc.id, discarded: true });
  await approve(sitePreviewTool as never, previewInput, "prev-create-2");
  await sitePreviewTool.execute(previewInput, { ...ctx, callId: "prev-create-2" });
  const promoteCard = await approve(sitePreviewTool as never, { action: "promote", docId: doc.id, expectedVersion: 1 }, "prev-promote");
  assert.match(promoteCard, /^Publish Site preview to live\nTest Site\nChanges · Preview due dates$/);
  // Changing the pending preview invalidates an older promote approval.
  const savedPage = page;
  page = { ...page, bytes: Buffer.from("export default async function Page(){ await requireMember(); return 'v3'; }") };
  await approve(sitePreviewTool as never, { ...previewInput, changes: "Updated preview" }, "prev-replace");
  await sitePreviewTool.execute({ ...previewInput, changes: "Updated preview" }, { ...ctx, callId: "prev-replace" });
  await assert.rejects(async () => sitePreviewTool.execute({ action: "promote", docId: doc.id, expectedVersion: 1 }, { ...ctx, callId: "prev-promote" }), /changed|approval/i);
  await approve(sitePreviewTool as never, { action: "discard", docId: doc.id }, "prev-clean");
  await sitePreviewTool.execute({ action: "discard", docId: doc.id }, { ...ctx, callId: "prev-clean" });
  page = savedPage;

  const draft = await readDocTool(() => site.blobs).execute({ docId: doc.id }, ctx);
  assert.ok("path" in draft && written.includes(draft.path + "/app/page.tsx"));

  // An update names the channel that gets the messages, but only for someone who can see that channel.
  const handler = eq(tables.eventHandler.sourceId, "site_" + doc.id);
  const [chat] = await db.insert(tables.chat).values({ organizationId: orgId, platform: "slack", channelId: "CPRIVATE", chatType: "group" }).returning();
  await db.update(tables.eventHandler).set({ deliveryChannel: "chat", targetChatId: chat!.id }).where(handler);
  assert.match(await approve(publishSiteTool, input, "hidden"), /Slack CPRIVATE/);
  room.members.push("USENDER");
  assert.match(await approve(publishSiteTool, input, "named"), /Messages go to · #partners/);

  // Deleting the message handler stops the messages, never the updates.
  await db.delete(tables.eventHandler).where(handler);
  assert.match(await approve(publishSiteTool, input, "update"), /nobody/);
  const published = await publishSiteTool.execute(input, { ...ctx, callId: "update" });
  assert.ok("siteUrl" in published);
  assert.equal(published.siteUrl, "https://waka-site-" + doc.id + ".vercel.app");
  assert.ok(published.readerUrl.endsWith("/p/" + doc.id));
  assert.equal(published.version, 2);
  assert.equal((await site.member("guest@example.org")).account, "North");
  const manage = manageDocTool(() => site.blobs);
  const restore = { action: "restore" as const, docId: doc.id, version: 1 };
  assert.match(await approve(manage, restore, "restore"), /Stored data stays as it is/);
  const restored = await manage.execute(restore, { ...ctx, callId: "restore" });
  assert.ok("storedDataRestored" in restored && restored.storedDataRestored === false);
  assert.equal(site.calls.builds, 3);
  assert.deepEqual(await siteDataTool.execute(query, ctx), { untrusted: true, count: 1, rows: [{ id: 42 }] });
  const domainPolicy = siteDomainTool.approval;
  assert.ok(domainPolicy && typeof domainPolicy === "object");
  assert.equal(await domainPolicy.request({ ...ctx, callId: "dom-list", toolInput: { docId: doc.id, action: "list" } } as never), "not-applicable");
  assert.equal(await domainPolicy.request({ ...ctx, callId: "dom-add", toolInput: { docId: doc.id, action: "add", hostname: "portal.example.com" } } as never), "not-applicable");
  const removePrompt = await approve(siteDomainTool as unknown as typeof siteDataTool, { docId: doc.id, action: "remove", hostname: "PORTAL.EXAMPLE.COM" }, "dom-rm");
  assert.match(removePrompt, /Disconnect Site custom domain/);
  assert.match(removePrompt, /portal\.example\.com/);
});

test("a Site published from Teams sends its messages to web chat", async t => {
  const w = await teamsWorkspace(t);
  const site = await testSite(t, w.orgId, w.userId);
  for (const scope of ["personal", "channel"] as const) {
    const ctx = { ...w.context(scope), getSandbox: async () => ({
      run: async () => ({ exitCode: 0 }), readFile: async () => new Response(await packSite(siteFiles([site.page]))).body,
    }) };
    const card = approvalCard(publishSiteTool, { path: "/tmp/site", title: "Orders" }, ctx);
    assert.equal(await card.request(), "user-approval");
    assert.match(await card.approve(), /Messages go to · [^\n]*private web chat/);
    const { docId } = await card.execute();
    const handler = await db.query.eventHandler.findFirst({ where: { sourceId: "site_" + docId } });
    assert.deepEqual([handler?.deliveryChannel, handler?.targetChatId], ["web", null]);
  }
});

test("the packaged notification signs the exact raw webhook body", async t => {
  const source = Buffer.from(siteSkill.files["starter/lib/waka.ts"]!).toString().replace('import "server-only";', "");
  const code = stripTypeScriptTypes(source);
  const { notifyWaka } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  const event = { type: "review", summary: "A request arrived", link: "https://example.test/requests" };
  const secret = "test-only";
  t.mock.property(process, "env", { ...process.env, WAKA_EVENT_URL: "https://example.test/webhook", WAKA_EVENT_SECRET: secret });
  let body: unknown;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    body = await authenticatedPayload(new Request(url, init), "hmac_sha256", secret);
    return new Response(null);
  });
  assert.equal(await notifyWaka(event), true);
  assert.equal(body, JSON.stringify(event));
});

test("packaged Site starter typechecks a page using the member-scoped query", { timeout: 110_000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "site-starter-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [path, bytes] of Object.entries(siteSkill.files)) {
    const dest = join(cwd, path.slice("starter/".length));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
  }
  await writeFile(join(cwd, "app/page.tsx"), `import { requireMember } from "@/lib/member";
import { query } from "@/lib/db";
export default async function Page() {
  await requireMember();
  const rows = await query\`SELECT 1\`;
  return <p>{rows.length}</p>;
}`);
  const run = (args: string[]) => promisify(execFile)("pnpm", args, { cwd, timeout: 80000 });
  await run(["install", "--ignore-scripts", "--frozen-lockfile"]);
  await run(["exec", "tsc", "--noEmit"]);
});
