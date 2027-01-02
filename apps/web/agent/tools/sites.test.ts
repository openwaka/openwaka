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
import { db, docDataSources, publishDoc, readDocSource, tables, type DocAsset } from "@waka/db";
import { eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { LOCALES } from "../../lib/locale";
import { testSite } from "../../lib/api/site-fixture";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { packSite, siteFiles, unpackSite } from "../../lib/api/site-source";
import { signSiteDataBody } from "../../lib/api/site-data-api";
import { approvalCard } from "../lib/approval-fixture";
import { slackWorkspace } from "../lib/slack-room-fixture";
import { teamsWorkspace } from "../lib/teams-room-fixture";
import skill, { siteSkill } from "../skills/site-with-login";
import sites, { publishSiteTool, siteDataTool, siteDomainTool, sitePreviewTool } from "./sites";
import { manageDocTool, readDocTool } from "./docs";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { parseJsonValue } = requireEve("#shared/json.js");
after(() => db.$client.end());

const languageFile = (language: string) => ({ path: "app/language.json", bytes: Buffer.from(JSON.stringify({ language })) });
const english = languageFile("en");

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

test("site_data returns Postgres rows that Eve accepts as JSON", async t => {
  const { orgId, userId, makeContext } = await slackWorkspace(t);
  const site = await testSite(t, orgId, userId);
  const { doc } = await site.publish([site.page, { path: "migrations/002_readings.sql", bytes: Buffer.from(`
    CREATE TABLE readings (
      taken_at timestamptz, local_time timestamp, day date, duration interval, payload bytea,
      low float8, high float8, missing float8, details jsonb, labels text[], amount numeric, sequence_id bigint
    );
    INSERT INTO readings VALUES (
      '2025-04-03 10:20:30+02', '2025-04-03 10:20:30', '2025-04-03', '2 days', decode('00ff', 'hex'),
      '-Infinity', 'Infinity', 'NaN', '{"values":[1,true,null]}', ARRAY['a','b'], 123456789012345678.90, 9007199254740993
    )`) }]);
  const result = await siteDataTool.execute({
    docId: doc.id, action: "query",
    statement: "SELECT *, ARRAY[taken_at, NULL] AS times, ARRAY[day, NULL]::date[] AS days FROM readings",
  }, makeContext("DDM") as unknown as ToolContext);
  const taken = "2025-04-03T08:20:30.000Z";
  assert.deepEqual(parseJsonValue(result), { untrusted: true, count: 1, rows: [{
    taken_at: taken, local_time: new Date(2025, 3, 3, 10, 20, 30).toISOString(), day: "2025-04-03",
    duration: "2 days", payload: "\\x00ff", low: "-Infinity", high: "Infinity", missing: "NaN",
    details: { values: [1, true, null] }, labels: ["a", "b"], amount: "123456789012345678.90",
    sequence_id: "9007199254740993", times: [taken, null], days: ["2025-04-03", null],
  }] });
});

test("publish_site asks for a language before approval and preserves the chosen value", async t => {
  const { orgId, userId, makeContext } = await slackWorkspace(t);
  const { page, calls, actor } = await testSite(t, orgId, userId);
  const blobs = workspaceBlobStore();
  let files: DocAsset[] = [page];
  const ctx = { ...makeContext("DDM"), getSandbox: async () => ({
    run: async () => ({ exitCode: 0 }), readFile: async () => new Response(await packSite(files)).body,
  }) };
  const create = { path: "/tmp/site", title: "Client portal" };
  assert.match(await approvalCard(publishSiteTool, create, ctx).denial(), /app\/language\.json.*auto/);
  for (const value of ["", '{"language":"  "}', "{}", '{"language":null}', "invalid"]) {
    files = [page, { path: english.path, bytes: Buffer.from(value) }];
    assert.match(await approvalCard(publishSiteTool, create, ctx).denial(), /app\/language\.json.*auto/);
  }
  assert.equal(calls.builds, 0);
  const manual = languageFile("pt-BR");
  files = [page, manual];
  const card = approvalCard(publishSiteTool, create, ctx);
  await card.approve();
  const { docId } = await card.execute() as { docId: string };
  const language = async () => {
    const { source } = await readDocSource({ ...actor, docId, blobs });
    const file = (await unpackSite(source)).find(file => file.path === english.path);
    assert.ok(file);
    return file;
  };
  assert.deepEqual(await language(), manual);

  // Store a snapshot from before the starter included app/language.json.
  await publishDoc({ actor, blobs, docId, expectedVersion: 1, sourceFormat: "app", source: await packSite([page]),
    bytes: Buffer.from("<html>Client portal</html>"), assets: [], deploySite: async doc => doc });
  const update = { path: create.path, docId, expectedVersion: 2, changes: "Update the welcome message" };
  const edited = { ...page, bytes: Buffer.from("export default async function Page(){ await requireMember(); return 'Welcome back'; }") };
  const blank = await language();
  assert.equal(JSON.parse(Buffer.from(blank.bytes).toString()).language, "");
  files = [edited, blank];
  assert.match(await approvalCard(publishSiteTool, update, ctx).denial(), /app\/language\.json.*content.*auto.*publish_site/);
  assert.equal(calls.builds, 1);
  const preview = approvalCard(sitePreviewTool, { action: "create", ...update }, ctx);
  await preview.approve();
  const result = await preview.execute();
  assert.ok(result.previewUrl);
  assert.match(String(result.warning), /app\/language\.json.*auto/);

  files = [edited, english];
  const retry = approvalCard(publishSiteTool, update, ctx);
  await retry.approve();
  assert.equal((await retry.execute()).version, 3);
  assert.deepEqual(await language(), english);

  const restore = approvalCard(manageDocTool(), { action: "restore", docId, version: 2 }, ctx);
  await restore.approve();
  assert.equal((await restore.execute()).version, 4);
  assert.deepEqual(await language(), blank);
  files = [edited, languageFile("auto")];
  const automatic = approvalCard(publishSiteTool, { ...update, expectedVersion: 4 }, ctx);
  await automatic.approve();
  assert.equal((await automatic.execute()).version, 5);
  assert.deepEqual(await language(), languageFile("auto"));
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
    run: async () => ({ exitCode: 0 }), readFile: async () => new Response(await packSite(siteFiles([page, english]))).body,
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
      run: async () => ({ exitCode: 0 }), readFile: async () => new Response(await packSite(siteFiles([site.page, english]))).body,
    }) };
    const card = approvalCard(publishSiteTool, { path: "/tmp/site", title: "Orders" }, ctx);
    assert.equal(await card.request(), "user-approval");
    assert.match(await card.approve(), /Messages go to · [^\n]*private web chat/);
    const { docId } = await card.execute();
    const handler = await db.query.eventHandler.findFirst({ where: { sourceId: "site_" + docId } });
    assert.deepEqual([handler?.deliveryChannel, handler?.targetChatId], ["web", null]);
  }
});

test("Site live data rejects unknown liveData() calls, localizes client scoping, and restores in manage_doc", async t => {
  const { orgId, userId, makeContext } = await slackWorkspace(t);
  const site = await testSite(t, orgId, userId);
  Object.assign(process.env, { OOMOL_PERSONAL_API_KEY: "team-key", OOMOL_PROJECT_API_KEY: "project-key", OOMOL_PROJECT_ID: "project", OOMOL_CONNECTOR_BASE_URL: "http://connector.test" });
  const upstream = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "connector.test") return upstream(input, init);
    if (url.pathname.startsWith("/v1/saas/actions/")) {
      return Response.json({ success: true, data: { output: { items: [{ id: 1, client_account: "North", status: "open" }] } } });
    }
    const { id, params } = JSON.parse(String(init?.body)) as { id: unknown; params: { arguments: { actionId: string } } };
    return Response.json({ jsonrpc: "2.0", id, result: { structuredContent: { action: { actionId: params.arguments.actionId, service: "crm", operationType: "read" } } } });
  });
  await db.insert(tables.connection).values({
    organizationId: orgId, provider: "crm", ownerMemberId: null, accountLabel: "Main CRM", status: "active",
    remoteUserId: "remote", connectedAccountId: "conn-site-live-1", providerConfigId: "config", remoteProjectId: "project",
  });

  const base = makeContext("DDM");
  let page = { path: "app/page.tsx", bytes: Buffer.from(`import { requireMember } from "@/lib/member";\nimport { liveData } from "@/lib/waka";\nexport default async function Page(){ await requireMember(); const d = await liveData("orders"); return <p>{d.rows.length}</p>; }`) };
  const ctx = { ...base, getSandbox: async () => ({
    run: async () => ({ exitCode: 0 }),
    readFile: async () => new Response(await packSite(siteFiles([page, english]))).body,
  }) } as unknown as ToolContext;

  const ordersSource = {
    name: "orders",
    source: { type: "connector" as const, service: "crm", account: "Main CRM", actionId: "crm.list_orders", input: {} },
    select: { rows: "items", fields: ["id", "client_account", "status"], accountField: "client_account" },
  };

  // Publishing a page that calls liveData("orders") without configuring data is rejected before approval.
  assert.match(await approvalCard(publishSiteTool, { path: "/tmp/site", title: "Client Portal" }, ctx).denial(), /liveData\(\) for "orders".*publish_site with data/);

  // Publish v1 with client-scoped live data and verify localized client scoping line across all 4 locales.
  const clientLines = new Set<string>();
  for (const locale of LOCALES) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
    const cardText = await approvalCard(publishSiteTool, { path: "/tmp/site", title: "Portal", data: [ordersSource] }, ctx).approve();
    const match = cardText.match(/^(?:Clients|客户|Clientes|Kunden) · .+$/m);
    assert.ok(match, `missing localized client viewers line for ${locale}: ${cardText}`);
    clientLines.add(match[0]);
  }
  assert.equal(clientLines.size, LOCALES.length);
  await db.update(tables.user).set({ locale: "en" }).where(eq(tables.user.id, userId));

  const create = approvalCard(publishSiteTool, { path: "/tmp/site", title: "Client Portal", data: [ordersSource] }, ctx);
  const createPrompt = await create.approve();
  assert.match(createPrompt, /Clients · only rows matching their account in client_account/);
  const v1 = await create.execute() as { docId: string; version: number };
  assert.equal(v1.version, 1);

  // site_preview accepts existing liveData("orders") but rejects unconfigured liveData("invoices").
  const okPreview = approvalCard(sitePreviewTool, { action: "create", docId: v1.docId, expectedVersion: 1, path: "/tmp/site", changes: "Tweak layout" }, ctx);
  assert.match(await okPreview.approve(), /^Deploy Site preview\nClient Portal/);
  page = { path: "app/page.tsx", bytes: Buffer.from(`import { requireMember } from "@/lib/member";\nimport { liveData } from "@/lib/waka";\nexport default async function Page(){ await requireMember(); const d = await liveData("invoices"); return <p>{d.rows.length}</p>; }`) };
  assert.match(await approvalCard(sitePreviewTool, { action: "create", docId: v1.docId, expectedVersion: 1, path: "/tmp/site", changes: "Add invoices" }, ctx).denial(), /liveData\(\) for "invoices".*publish_site with data/);

  // Publish v2 removing live data (plain page).
  page = site.page;
  const v2Card = approvalCard(publishSiteTool, { path: "/tmp/site", docId: v1.docId, expectedVersion: 1, changes: "Remove live data", data: [] }, ctx);
  assert.match(await v2Card.approve(), /no live data/i);
  const v2 = await v2Card.execute() as { version: number };
  assert.equal(v2.version, 2);

  // Restoring v1 in chat through manage_doc shows both Site restore notice and live data lines, and succeeds with confirmData.
  const manage = manageDocTool();
  const restoreCard = approvalCard(manage, { action: "restore", docId: v1.docId, version: 1, language: "en" }, ctx);
  const restorePrompt = await restoreCard.approve();
  assert.match(restorePrompt, /Only the Site code will be restored\. Stored data stays as it is\./);
  assert.match(restorePrompt, /Fields shown · items: id, client_account, status/);
  assert.match(restorePrompt, /Clients · only rows matching their account in client_account/);
  const restored = await restoreCard.execute() as { version: number; storedDataRestored: boolean };
  assert.equal(restored.version, 3);
  assert.equal(restored.storedDataRestored, false);
  const [latestVersion] = await db.query.docVersion.findMany({ where: { docId: v1.docId, number: 3 }, columns: { id: true } });
  const restoredSources = await docDataSources(latestVersion!.id);
  assert.equal(restoredSources.length, 1);
  assert.equal(restoredSources[0]!.selection.accountField, "client_account");
});

test("renaming a Site uses one Update Site card, redirects manage_doc rename, and supports preview rename", async t => {
  const { orgId, userId, makeContext } = await slackWorkspace(t);
  const site = await testSite(t, orgId, userId);
  const { doc } = await site.publish([site.page, { path: "migrations/002_rows.sql",
    bytes: Buffer.from("CREATE TABLE approvals(id int, status text); INSERT INTO approvals VALUES (1, 'approved')") }]);
  const base = makeContext("DDM");
  const ctx = { ...base, getSandbox: async () => ({
    run: async () => ({ exitCode: 0 }),
    readFile: async () => new Response(await packSite(siteFiles([site.page, english]))).body,
  }) } as unknown as ToolContext;

  // 1. Calling manage_doc rename on a Site shows no approval card and directs Waka to publish_site / site_preview.
  const manage = manageDocTool(() => site.blobs);
  assert.match(
    await approvalCard(manage, { action: "rename", docId: doc.id, title: "Client room" }, ctx).denial(),
    /publish_site.*site_preview/,
  );
  assert.equal((await db.query.doc.findFirst({ where: { id: doc.id } }))?.title, "Test Site");

  // 2. publish_site update with a new title produces a single Update Site card showing old → new title.
  const renameInput = { path: "/tmp/site", docId: doc.id, expectedVersion: 1, title: "Client room", changes: "Rename the site to Client room" };
  const deniedCard = approvalCard(publishSiteTool, renameInput, ctx);
  assert.equal(await deniedCard.request(), "user-approval");
  assert.match(deniedCard.prompt(), /^Update Site\nTest Site → Client room\nChanges · Rename the site to Client room\n/);
  // Denying leaves both Waka DB title and live deployment unchanged.
  assert.equal(site.calls.builds, 1);
  assert.equal((await db.query.doc.findFirst({ where: { id: doc.id } }))?.title, "Test Site");

  // Approving updates both live WAKA_SITE_TITLE and Waka DB title while preserving stored data.
  const approvedCard = approvalCard(publishSiteTool, renameInput, ctx);
  assert.match(await approvedCard.approve(), /^Update Site\nTest Site → Client room\nChanges · Rename the site to Client room\n/);
  const published = await approvedCard.execute() as { version: number };
  assert.equal(published.version, 2);
  assert.equal(site.calls.lastDeployTitle, "Client room");
  assert.equal((await db.query.doc.findFirst({ where: { id: doc.id } }))?.title, "Client room");
  assert.deepEqual(await siteDataTool.execute({ docId: doc.id, action: "query", statement: "SELECT status FROM approvals" }, ctx), {
    untrusted: true, count: 1, rows: [{ status: "approved" }],
  });

  // Passing the same title does not show an arrow.
  const sameTitleCard = approvalCard(publishSiteTool, { ...renameInput, expectedVersion: 2, title: "Client room", changes: "Refresh copy" }, ctx);
  assert.match(await sameTitleCard.approve(), /^Update Site\nClient room\nChanges · Refresh copy\n/);

  // 3. site_preview create + promote carry the new title through preview cards and live promotion.
  const prevCreate = approvalCard(sitePreviewTool, { action: "create", docId: doc.id, expectedVersion: 2, path: "/tmp/site", title: "Client lounge", changes: "Rename to Client lounge" }, ctx);
  assert.match(await prevCreate.approve(), /^Deploy Site preview\nClient room → Client lounge\nChanges · Rename to Client lounge$/);
  await prevCreate.execute();
  assert.equal(site.calls.lastPreviewTitle, "Client lounge");
  assert.equal((await db.query.doc.findFirst({ where: { id: doc.id } }))?.title, "Client room");

  const prevPromote = approvalCard(sitePreviewTool, { action: "promote", docId: doc.id, expectedVersion: 2 }, ctx);
  assert.match(await prevPromote.approve(), /^Publish Site preview to live\nClient room → Client lounge\nChanges · Rename to Client lounge$/);
  const promoted = await prevPromote.execute() as { version: number };
  assert.equal(promoted.version, 3);
  assert.equal(site.calls.lastDeployTitle, "Client lounge");
  assert.equal((await db.query.doc.findFirst({ where: { id: doc.id } }))?.title, "Client lounge");
});

test("Site forms with missing or invalid IDs still send the original notice without either ID", async t => {
  const source = Buffer.from(siteSkill.files["starter/lib/waka.ts"]!).toString().replace('import "server-only";', "");
  const { notifyWaka } = await import("data:text/javascript," + encodeURIComponent(stripTypeScriptTypes(source)));
  t.mock.property(process, "env", { ...process.env, WAKA_EVENT_URL: "https://example.test", WAKA_EVENT_SECRET: "test-only" });
  const errors = t.mock.method(console, "error", () => {});
  const deliveries: string[] = [];
  const bodies: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    deliveries.push(new Headers(init.headers).get("x-waka-event-id")!);
    bodies.push(await authenticatedPayload(new Request(url, init), "hmac_sha256", "test-only"));
    return new Response(null);
  });
  const event = { type: "submitted", summary: "Received", link: "https://example.test/orders" };
  const invalid = [{ formId: "orders" }, { data: { id: "42" } },
    ...[undefined, "", "has spaces", "x".repeat(129), "ok\n", 42].flatMap(bad => [
      { formId: "orders", data: { id: bad } }, { formId: bad, data: { id: "42" } },
    ])];
  for (const ids of invalid) assert.equal(await notifyWaka({ ...event, ...ids }), true);
  assert.deepEqual(bodies, invalid.map(() => JSON.stringify(event)));
  assert.equal(new Set(deliveries).size, invalid.length);
  for (const id of deliveries) assert.match(id, /^[a-f0-9-]{36}$/);
  const valid = { ...event, formId: "A_.:/#@+=-", data: { id: "x".repeat(128) } };
  assert.equal(await notifyWaka(valid), true);
  assert.equal(bodies.at(-1), JSON.stringify(valid));
  assert.deepEqual(errors.mock.calls.map(call => call.arguments),
    invalid.map(() => ["Setall event omits both IDs because a form or record ID is missing or invalid"]));
});

test("the packaged notification and liveData helper sign requests and handle preview mode", async t => {
  const dir = await mkdtemp(join(tmpdir(), "waka-helper-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = Buffer.from(siteSkill.files["starter/lib/waka.ts"]!).toString().replace('import "server-only";', "");
  await writeFile(join(dir, "member.mjs"), `export async function requireMember() { return { email: "client@example.org", name: "Client", role: "client", account: "North" }; }\n`);
  await writeFile(join(dir, "waka.mjs"), stripTypeScriptTypes(source).replace("./member", "./member.mjs"));
  const { notifyWaka, liveData } = await import(new URL("file://" + join(dir, "waka.mjs")).href);
  const event = { type: "review", summary: "A request arrived", link: "https://example.test/requests" };
  const secret = "test-only";
  const env: NodeJS.ProcessEnv = { ...process.env, WAKA_EVENT_URL: "https://example.test/webhook", WAKA_EVENT_SECRET: secret };
  t.mock.property(process, "env", env);
  let body: unknown;
  const deliveries: string[] = [];
  let liveFetchCount = 0;
  let fetchBehavior: "ok" | "stopped" | "error" | "throw" = "ok";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/webhook")) {
      deliveries.push(new Headers(init.headers).get("x-waka-event-id")!);
      body = await authenticatedPayload(new Request(url, init), "hmac_sha256", secret);
      return new Response(null);
    }
    liveFetchCount += 1;
    const raw = String(init.body);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("x-waka-signature"), signSiteDataBody("data-secret", headers.get("x-waka-timestamp")!, raw));
    assert.deepEqual(JSON.parse(raw), { role: "client", account: "North", names: ["orders"] });
    if (fetchBehavior === "throw") throw new Error("network down");
    if (fetchBehavior === "error") return new Response("unavailable", { status: 503 });
    if (fetchBehavior === "stopped") {
      return Response.json({
        sources: { orders: { rows: [], updatedAt: null, stale: true, stopped: true } },
        nextRefreshAt: "2026-12-28T00:05:00.000Z",
      });
    }
    return Response.json({
      sources: { orders: { rows: [{ id: 1 }], updatedAt: "2026-12-28T00:00:00.000Z", stale: false, stopped: false } },
      nextRefreshAt: "2026-12-28T00:05:00.000Z",
    });
  });
  assert.equal(await notifyWaka(event), true);
  assert.equal(body, JSON.stringify(event));

  const submission = { ...event, formId: "review", data: { id: "R-8" } };
  assert.equal(await notifyWaka(submission), true);
  assert.equal(body, JSON.stringify(submission));
  assert.equal(await notifyWaka({ ...submission, summary: "Reformatted" }), true);
  assert.equal(deliveries[1], deliveries[2]);
  await notifyWaka({ ...submission, formId: "other" });
  await notifyWaka({ ...submission, data: { id: "R-9" } });
  assert.equal(new Set(deliveries).size, 4);

  // Preview mode returns preview: true without hitting WAKA_DATA_URL.
  env.WAKA_SITE_PREVIEW = "1";
  env.WAKA_DATA_URL = "https://example.test/api/sites/1/data";
  env.WAKA_DATA_SECRET = "data-secret";
  assert.deepEqual(await liveData("orders"), { rows: [], updatedAt: null, stale: false, stopped: false, preview: true, nextRefreshAt: null });
  assert.equal(liveFetchCount, 0);

  // Live mode sends a signed request and returns nextRefreshAt with preview: false.
  delete env.WAKA_SITE_PREVIEW;
  assert.deepEqual(await liveData("orders"), {
    rows: [{ id: 1 }], updatedAt: "2026-12-28T00:00:00.000Z", stale: false, stopped: false, preview: false, nextRefreshAt: "2026-12-28T00:05:00.000Z",
  });
  assert.equal(liveFetchCount, 1);

  // Stopped sources clear nextRefreshAt so auto-refresh stops.
  fetchBehavior = "stopped";
  assert.deepEqual(await liveData("orders"), {
    rows: [], updatedAt: null, stale: true, stopped: true, preview: false, nextRefreshAt: null,
  });

  // Transient server/network errors keep stale: true without throwing and schedule a retry timestamp.
  fetchBehavior = "error";
  const errResult = await liveData("orders");
  assert.equal(errResult.stale, true);
  assert.equal(errResult.stopped, false);
  assert.ok(typeof errResult.nextRefreshAt === "string" && Number.isFinite(Date.parse(errResult.nextRefreshAt)));

  fetchBehavior = "throw";
  const throwResult = await liveData("orders");
  assert.equal(throwResult.stale, true);
  assert.equal(throwResult.stopped, false);
  assert.ok(typeof throwResult.nextRefreshAt === "string" && Number.isFinite(Date.parse(throwResult.nextRefreshAt)));
});

test("packaged Site starter typechecks a page using the member-scoped query, liveData, and LiveDataRefresh", { timeout: 110_000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "site-starter-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [path, bytes] of Object.entries(siteSkill.files)) {
    const dest = join(cwd, path.slice("starter/".length));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
  }
  await writeFile(join(cwd, "app/page.tsx"), `import { requireMember } from "@/lib/member";
import { query } from "@/lib/db";
import { liveData } from "@/lib/waka";
import { LiveDataRefresh } from "@/components/live-data-refresh";
export default async function Page() {
  await requireMember();
  const rows = await query\`SELECT 1\`;
  const live = await liveData<{ id: number }>("orders");
  return (
    <>
      <LiveDataRefresh nextRefreshAt={live.nextRefreshAt} />
      <p>{rows.length}:{live.rows.length}:{String(live.preview)}:{String(live.stopped)}:{String(live.stale)}</p>
    </>
  );
}`);
  const run = (args: string[]) => promisify(execFile)("pnpm", args, { cwd, timeout: 80000 });
  await run(["install", "--ignore-scripts", "--frozen-lockfile"]);
  await run(["exec", "tsc", "--noEmit"]);
});
