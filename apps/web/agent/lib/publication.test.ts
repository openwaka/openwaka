import { testSite } from "../../lib/api/site-fixture";
import { slackRoomFixture, slackWorkspace } from "./slack-room-fixture";
import {
  DocError,
  LocalDirBlobStore,
  S3BlobStore,
  db,
  deleteDoc,
  openDocAttachment,
  publishDoc,
  readDoc,
  readDocHtml,
  readDocPdf,
  readDocSource,
  requireRow,
  tables,
  updateDoc,
} from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";

import { emptySessionView, foldEvents } from "eve/events";
import type { ToolContext } from "eve/tools";

import { uploadDocPdf } from "../channels/slack";
import pruneSchedule from "../schedules/prune-doc-artifacts";
import { docAttachmentName, deleteDocTool, exportDocPdfTool, listDocsTool, publishDocTool, readDocTool } from "../tools/docs";
import { localizeSlackApprovalCard } from "./approval-ux";
import { markExternalSlackTurn } from "./slack-external-review";
import { telegramAuth } from "./telegram-auth";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { serializeCoreEntries, deserializeValidatedCoreEntries } = requireEve("#context/serialize.js");

async function deletionFixture(t: TestContext) {
  const { orgId, userId, makeContext } = await slackWorkspace(t);
  const actor = { organizationId: orgId, userId };
  const blobs = new MemoryBlobStore();
  const { doc } = await publishDoc({
    actor, blobs, title: "Launch\u2028  notes", bytes: Buffer.from("<html>Draft</html>"), source: Buffer.from("Draft"), assets: [],
    attachments: [{ path: "attachments/summary.csv", bytes: Buffer.from("Units\n3") }],
  });
  const input = { docId: doc.id };
  const slack = makeContext("CPUBLIC").session;
  const peer = { orgId, userId: await makeTestUser(), memberId: randomUUID() };
  await db.insert(tables.member).values({ id: peer.memberId, organizationId: orgId, userId: peer.userId, role: "member" });
  t.after(() => dropTestUsers([peer.userId]));
  const web = { ...slack, auth: { current: memberAuth("waka-web", peer) } };
  const tool = deleteDocTool(() => blobs);
  assert.equal(tool.availableInSubagents, false);
  const approval = tool.approval;
  assert.ok(approval && typeof approval === "object" && approval.prompt && approval.response);
  const request = (session: typeof web, callId: string, toolInput: unknown = input) =>
    approval.request({ session, callId, toolInput } as never);
  const prompt = (callId: string) => approval.prompt!({ callId, input, toolName: "delete_doc" });
  const execute = (session: typeof web, callId: string, responder?: typeof web.auth.current) =>
    tool.execute(input, { session, callId, approval: responder && { responder } } as unknown as ToolContext);
  const files = () => Array.fromAsync(blobs.objects().list(`${orgId}/docs/${doc.id}/`));
  return { actor, doc, slack, peer, web, request, prompt, response: approval.response, execute, files, blobs };
}

test("delete_doc explicitly confirms permanent Site data loss and removes both projects", async t => {
  const { orgId, userId, makeContext } = await slackWorkspace(t);
  const site = await testSite(t, orgId, userId);
  const { doc } = await site.publish();
  const session = makeContext("DDM").session;
  const tool = deleteDocTool(() => site.blobs), approval = tool.approval;
  assert.ok(approval && typeof approval === "object" && approval.prompt);
  const input = { docId: doc.id }, callId = "delete-site";
  await contextStorage.run(new ContextContainer(), async () => {
    assert.equal(await approval.request({ session, callId, toolInput: input } as never), "user-approval");
    assert.match(approval.prompt!({ input, callId, toolName: "delete_doc" }), /all stored data/);
    await tool.execute(input, { session, callId, approval: { responder: session.auth.current } } as unknown as ToolContext);
  });
  assert.deepEqual(site.calls.removed, ["api.vercel.com", "console.neon.tech"]);
  assert.equal(await db.query.doc.findFirst({ where: { id: doc.id } }), undefined);
});

test("delete_doc requires the Slack requester and deletes the team Doc, versions and blobs only after confirmation", async t => {
  const { doc, slack, peer, request, prompt, response, execute, files } = await deletionFixture(t);
  const requester = slack.auth.current;
  const other = memberAuth("waka-slack", peer, { slackThreadId: "CPUBLIC:123.456", slackUserId: "UOTHER" });
  const first = new ContextContainer();
  await contextStorage.run(first, async () => {
    assert.equal(await request(slack, "team"), "user-approval");
    assert.match(prompt("team"), /Permanently delete Doc “Launch notes”/);
    assert.doesNotMatch(prompt("team"), /public|link/i);
    for (const principal of [requester, other]) {
      const answer = await response({ request: { principal: requester }, response: { principal, decision: "approve" } } as never);
      assert.equal(answer.status, principal === requester ? "allowed" : "rejected");
    }
    await assert.rejects(async () => execute(slack, "team"), /requester's approval/);
    await assert.rejects(async () => execute(slack, "team", other), /requester's approval/);
    assert.equal((await files()).length, 3);
  });
  const resumed = await deserializeValidatedCoreEntries(JSON.parse(JSON.stringify(serializeCoreEntries(first))));
  await contextStorage.run(resumed, async () => {
    assert.deepEqual(await execute(slack, "team", requester), {
      docId: doc.id, title: doc.title, visibility: "team", deleted: true, cleanupPending: false,
    });
  });
  assert.equal(await db.query.doc.findFirst({ where: { id: doc.id } }), undefined);
  assert.equal(await db.query.docVersion.findFirst({ where: { docId: doc.id } }), undefined);
  assert.deepEqual(await files(), []);
});

test("delete_doc refuses invalid, missing, cross-team and unauthorized targets before approval and rechecks admin rights", async t => {
  const { actor, doc, peer, web, request, execute, files } = await deletionFixture(t);
  await updateDoc(actor, doc.id, { visibility: "public" });
  const orgId = await makeTestOrg();
  t.after(() => dropTestOrgs([orgId]));
  const other = { ...peer, memberId: randomUUID(), orgId };
  await db.insert(tables.member).values({ id: other.memberId, organizationId: orgId, userId: peer.userId, role: "admin" });
  const otherTeam = { ...web, auth: { current: memberAuth("waka-web", other) } };
  await contextStorage.run(new ContextContainer(), async () => {
    const missing = { type: "denied", reason: "The Doc could not be found in this team." };
    assert.deepEqual(await request(web, "missing", { docId: randomUUID() }), missing);
    assert.deepEqual(await request(otherTeam, "other"), missing);
    assert.deepEqual(await request(web, "peer"), { type: "denied", reason: "Only the Doc creator or a workspace admin can delete this Doc." });
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, peer.memberId));
    assert.deepEqual(await request(web, "extra", { docId: doc.id, confirmed: true }), {
      type: "denied", reason: "Invalid tool arguments. Check the input schema.",
    });
    assert.equal(await request(web, "admin"), "user-approval");
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, peer.memberId));
    await assert.rejects(async () => execute(web, "admin", web.auth.current), /creator or a workspace admin/);
    assert.equal((await readDoc({ docId: doc.id })).doc.id, doc.id);
    assert.equal((await files()).length, 3);
  });
});

test("delete_doc warns in all four locales, rejects stale team approval and invalidates the public link on admin approval", async t => {
  const { actor, doc, peer, web, request, prompt, execute, files } = await deletionFixture(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, peer.memberId));
  await contextStorage.run(new ContextContainer(), async () => {
    assert.equal(await request(web, "before-sharing"), "user-approval");
    await updateDoc(actor, doc.id, { visibility: "public" });
    // Eve runs the request policy again when resuming an approved call.
    assert.equal(await request(web, "before-sharing"), "user-approval");
    await assert.rejects(async () => execute(web, "before-sharing", web.auth.current), /sharing changed/);
    for (const [locale, warning] of [
      ["en", /Permanently delete.*publicly shared.*immediately invalidate its public share link/],
      ["zh", /永久删除.*已公开分享.*公开链接会立即失效/],
      ["pt-BR", /Excluir permanentemente.*é público.*link público deixará de funcionar imediatamente/],
      ["de", /endgültig löschen.*öffentlich freigegeben.*öffentliche Link.*sofort ungültig/],
    ] as const) {
      await db.update(tables.user).set({ locale }).where(eq(tables.user.id, peer.userId));
      assert.equal(await request(web, locale), "user-approval");
      assert.match(prompt(locale), /Launch notes/);
      assert.match(prompt(locale).replaceAll("\n", " "), warning);
    }
    const card = localizeSlackApprovalCard({
      interaction: { status: "open", call: { name: "delete_doc" }, request: { kind: "approval", prompt: prompt("en") } },
    }, { controls: { text: "", blocks: [{ type: "container", child_blocks: [{ type: "rich_text" }] }] } });
    assert.match(JSON.stringify(card.controls.blocks[0]?.child_blocks), /immediately invalidate its public share link/);
    assert.equal((await readDoc({ docId: doc.id })).doc.visibility, "public");
    assert.deepEqual(await execute(web, "de", web.auth.current), {
      docId: doc.id, title: doc.title, visibility: "public", deleted: true, cleanupPending: false,
    });
    await assert.rejects(readDoc({ docId: doc.id }), /not_found/);
    assert.deepEqual(await files(), []);
  });
});

test("delete_doc needs fresh confirmation after a rename and reports deferred blob cleanup", async t => {
  const { actor, doc, slack, request, execute, blobs, files } = await deletionFixture(t);
  await contextStorage.run(new ContextContainer(), async () => {
    assert.equal(await request(slack, "original"), "user-approval");
    await updateDoc(actor, doc.id, { title: "Release notes" });
    await assert.rejects(async () => execute(slack, "original", slack.auth.current), /title or sharing changed/);
    assert.equal(await request(slack, "renamed"), "user-approval");
    t.mock.method(blobs.objects(), "deleteMany", async () => { throw new Error("storage unavailable"); });
    assert.deepEqual(await execute(slack, "renamed", slack.auth.current), {
      docId: doc.id, title: "Release notes", visibility: "team", deleted: true, cleanupPending: true,
    });
    await assert.rejects(readDoc({ ...actor, docId: doc.id }), /not_found/);
    assert.equal((await files()).length, 3);
  });
});

test("publish_doc creates a team Doc with Markdown source and the creator's permissions", async () => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Docs team", slug: orgId });
  async function person(role?: string) {
    const userId = randomUUID();
    const memberId = randomUUID();
    await db.insert(tables.user).values({ id: userId, name: "Docs fixture", email: `${userId}@example.test` });
    if (role) await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role });
    return { orgId, userId, memberId };
  }
  const [creator, peer, admin, outsider] = await Promise.all([person("member"), person("member"), person("admin"), person()]);
  function context(identity: typeof creator, channel: Parameters<typeof memberAuth>[0]) {
    return { session: { auth: { current: memberAuth(channel, identity) } } } as unknown as ToolContext;
  }
  const blobs = new MemoryBlobStore();
  const tool = publishDocTool(() => blobs, "https://example.test");
  const input = { title: "<Test & review>", markdown: "# Plan\n\n**Ready**\n\n<script>alert(1)</script>" };
  const result = await tool.execute(input, context(creator, "waka-web"));
  assert.ok("url" in result);
  const { url, title } = result;
  assert.equal(title, input.title);
  assert.match(url, /^https:\/\/example\.test\/p\/[^/]+$/);
  const docId = url.split("/").at(-1)!;
  const owner = await readDoc({ docId, userId: creator.userId });
  assert.equal(owner.doc.visibility, "team");
  assert.equal(owner.doc.createdByUserId, creator.userId);
  assert.equal(owner.canManage, true);
  assert.equal((await readDoc({ docId, userId: peer.userId })).canManage, false);
  assert.equal((await readDoc({ docId, userId: admin.userId })).canManage, true);
  await assert.rejects(readDoc({ docId, userId: outsider.userId }), /not_found/);
  await assert.rejects(async () => tool.execute(input, context(outsider, "waka-web")), /current workspace member/);
  const html = await readDocHtml({ docId, userId: peer.userId, blobs });
  const rendered = Buffer.from(html.bytes).toString();
  assert.match(rendered, /<title>&lt;Test &amp; review&gt;<\/title>/);
  assert.match(rendered, /<meta name="waka-renderer" content="markdown-v2">/);
  assert.match(rendered, /class="prose doc-article"/);
  assert.match(rendered, /<h1\b[^>]*>Plan<\/h1>/);
  assert.match(rendered, /<strong>Ready<\/strong>/);
  assert.match(rendered, /<script defer src="https:\/\/example\.test\/docs-runtime\/v1\/ui\.js"><\/script>/);
  assert.doesNotMatch(rendered, /<script>|alert\(1\)/);
  const { source } = await readDocSource({ docId, userId: creator.userId, blobs });
  assert.equal(Buffer.from(source).toString(), input.markdown);
});


test("the daily schedule removes files left by a failed Doc deletion after the grace period", async (t) => {
  const organizationId = randomUUID(), userId = randomUUID();
  const actor = { organizationId, userId };
  await db.insert(tables.organization).values({ id: organizationId, name: "Docs", slug: organizationId });
  await db.insert(tables.user).values({ id: userId, name: "Author", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ ...actor, id: randomUUID(), role: "member" });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, organizationId)).returning().then(([row]) => requireRow(row));
    await db.delete(tables.user).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
  });

  const blobs = new MemoryBlobStore();
  t.mock.property(process, "env", { ...process.env, WAKA_S3_BUCKET_NAME: "docs-test", WAKA_AWS_REGION: "us-east-1", WAKA_AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/test", VERCEL: "" });
  t.mock.method(S3BlobStore, "fromConfig", () => blobs);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { doc, version } = await publishDoc({
    actor, blobs, title: "Draft", bytes: Buffer.from("<html>Draft</html>"), source: Buffer.from("Draft"), assets: [],
  });
  const objects = blobs.objects();
  const key = `${organizationId}/docs/${doc.id}/${version.id}/index.html`;
  const outage = t.mock.method(objects, "deleteMany", async () => { throw new Error("storage unavailable"); });
  assert.deepEqual(await deleteDoc(actor, doc.id, blobs), { deleted: true, cleanupPending: true });
  outage.mock.restore();

  const log = t.mock.method(console, "info", () => {});
  await pruneSchedule.run();
  assert.ok(await objects.head(key));
  t.mock.timers.tick(25 * 60 * 60 * 1000);
  await pruneSchedule.run();
  assert.equal(await objects.head(key), null);
  const docLogs = log.mock.calls.filter(call => call.arguments[0] === "Pruned Doc artifacts");
  assert.deepEqual(docLogs.map(call => call.arguments[1]), [{ removed: 0 }, { removed: 2 }]);
});

test("the Amazon report generator publishes native distribution tables and names its companion CSVs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "waka-amazon-report-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const products = [
    { asin: "B012345678", title: "Vacuum bags for travel with hand pump", brand: "Fixture", price: 25, monthlySalesUnits: 100, monthlySalesRevenue: 2500, rating: 4.5, ratings: 25, imageUrl: "https://example.test/product.jpg" },
    { asin: "B012345679", title: "Vacuum bags for travel with electric pump", brand: "Second", price: 80, monthlySalesUnits: 25, monthlySalesRevenue: 2000, rating: 4.1, ratings: 50, imageUrl: "http://example.test/insecure.jpg" },
  ];
  await writeFile(join(dir, "aisa-samples.json"), JSON.stringify({
    response: { results: [{ call_id: "top100", data: { keyword: "travel vacuum bags", dataSnapshotMonth: "2026-10", products } }] },
  }));
  await writeFile(join(dir, "keepa-identity-projection.json"), JSON.stringify({
    projection: products.map(({ asin }) => ({ asin, parent: asin })),
  }));
  const script = fileURLToPath(new URL("../../../../skills/amazon-category-report/scripts/build_first_batch.py", import.meta.url));
  execFileSync("python3", ["-B", script, "--evidence-dir", dir, "--allow-legacy-evidence", "--output-dir", dir, "--report-mode", "full", "--collection-date", "2026-11-01"]);
  const markdown = await readFile(join(dir, "first-batch-report.md"), "utf8");
  const reportTables = await readFile(join(dir, "tables-and-charts.md"), "utf8");
  for (const source of [markdown, reportTables]) {
    assert.match(source, /手泵套装 \| 1（50.00%）/);
    assert.doesNotMatch(source, /mermaid|xychart-beta/);
  }

  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Report fixture", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Report author", email: `${userId}@example.test` });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  const blobs = new MemoryBlobStore();
  const ctx = { session: { auth: { current: memberAuth("waka-web", { orgId, userId, memberId }) } } } as unknown as ToolContext;
  const doc = await publishDocTool(() => blobs, "https://example.test").execute({ title: "Report fixture", markdown }, ctx);
  assert.ok("url" in doc);
  const docId = new URL(doc.url).pathname.split("/").pop()!;
  const rendered = Buffer.from((await readDocHtml({ docId, userId, blobs })).bytes).toString();
  for (const heading of ["赛道", "价格带", "评分段", "评论数段"]) assert.ok(rendered.includes(`<th>${heading}</th>`));
  assert.match(rendered, /<img src="https:\/\/example\.test\/product\.jpg"/);
  assert.doesNotMatch(rendered, /insecure\.jpg|href="[^"]*\.csv"/);
  for (const csv of ["top100-candidates-47col.csv", "candidate-audit.csv", "supplemental-candidates.csv"]) {
    assert.ok(rendered.includes(`<code>${csv}</code>`));
    assert.ok((await readFile(join(dir, csv))).length > 0);
  }
});

test("export_doc_pdf scopes reads and cached Telegram and Slack deliveries to the active organization", async (t) => {
  async function identity() {
    const orgId = randomUUID();
    const userId = randomUUID();
    const memberId = randomUUID();
    await db.insert(tables.organization).values({ id: orgId, name: "Docs fixture", slug: orgId });
    await db.insert(tables.user).values({ id: userId, name: "Docs fixture", email: `${userId}@test.invalid`, emailVerified: true });
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "admin" });
    t.after(async () => {
      await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
      await db.delete(tables.user).where(eq(tables.user.id, userId)).returning().then(([row]) => requireRow(row));
    });
    return { orgId, userId, memberId };
  }
  const creator = await identity();
  const outsider = await identity();
  const directory = await mkdtemp(join(tmpdir(), "doc-pdf-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const blobs = new LocalDirBlobStore(directory);
  const origin = "https://waka.example";
  const pdfBytes = "%PDF-1.7 test bytes";
  const renderer = t.mock.fn(async () => Buffer.from(pdfBytes));
  const tool = exportDocPdfTool(() => blobs, (input) => readDocPdf(input, renderer), origin);
  const context = (current: ReturnType<typeof memberAuth>, metadata = {}) => ({
    session: { auth: { current } }, channel: { metadata },
    abortSignal: new AbortController().signal,
  }) as unknown as ToolContext;
  const { doc, version } = await publishDoc({
    actor: { organizationId: creator.orgId, userId: creator.userId }, blobs, title: "Quarterly report",
    bytes: Buffer.from("<html><body>Report</body></html>"), source: Buffer.from("Report"), assets: [],
  });
  const reader = { doc: `${origin}/p/${doc.id}` };
  const otherMember = { ...creator, orgId: outsider.orgId, memberId: randomUUID() };
  await db.insert(tables.member).values({ id: otherMember.memberId, organizationId: otherMember.orgId, userId: creator.userId, role: "member" });
  const otherTeam = context(memberAuth("waka-web", otherMember));
  const notFound = (error: unknown) => error instanceof DocError && error.code === "not_found";
  await assert.rejects(async () => tool.execute({ doc: doc.id }, otherTeam), notFound);
  const outsiderContext = context(memberAuth("waka-web", outsider));
  await assert.rejects(async () => tool.execute(reader, outsiderContext), /not_found/);
  assert.equal(renderer.mock.callCount(), 0);

  const chatId = "5551234";
  const boundAt = new Date();
  await db.insert(tables.telegramBinding).values({ memberId: creator.memberId, telegramUserId: chatId, boundAt });
  t.mock.property(process, "env", {
    ...process.env, WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "", VERCEL: "",
    WAKA_LOCAL_BLOB_DIR: directory, TELEGRAM_BOT_TOKEN: "fixture-telegram-token",
  });
  const requests: FormData[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.pathname, "/botfixture-telegram-token/sendDocument");
    assert.ok(init?.body instanceof FormData);
    requests.push(init.body);
    return Response.json({ ok: true, result: { message_id: 1 } });
  });

  const telegram = telegramAuth({ ...creator, boundAt }, chatId);
  await assert.rejects(async () => tool.execute(reader, context(telegram, { chatId: "5551235" })), /no longer linked/);
  assert.equal(requests.length, 0);
  const result = await tool.execute({ doc: "Quarterly report" }, context(telegram, { chatId }));
  assert.ok("filename" in result);
  assert.equal(result.version, 1);
  assert.equal(result.filename, "Quarterly report-v1.pdf");
  assert.equal(requests.length, 1);
  const tgBody = requests[0];
  assert.equal(tgBody.get("chat_id"), chatId);
  const tgFile = tgBody.get("document") as File;
  assert.equal(tgFile.name, result.filename);
  assert.equal(tgFile.type, "application/pdf");
  assert.equal(await tgFile.text(), pdfBytes);

  assert.equal(renderer.mock.callCount(), 1);

  // Slack rereads the settled export under the member active at delivery.
  const settled = {
    type: "call.settled", data: { callId: "export", outcome: "completed", output: result },
  } as const;
  const view = foldEvents(emptySessionView(), [{
    type: "call.requested", data: { callId: "export", capability: { kind: "tool", name: "export_doc_pdf" }, owner: { turnId: "turn" } },
  } as const, settled].map((event, line) => ({ ...event, meta: { position: { line, index: 0 }, at: new Date().toISOString(), endOfLine: true } })));
  const uploadFiles = t.mock.fn();
  const { team, attrs, room } = await slackRoomFixture(t, creator.orgId, { USENDER: `${creator.userId}@test.invalid` });
  const deliver = async (member: typeof creator) => uploadDocPdf(settled, {
    view, session: { auth: { current: memberAuth("waka-slack", member, attrs("CPDF:1.2")) } },
    channel: { state: { installationTeamId: team }, slack: { channelId: "CPDF", threadTs: "1.2", uploadFiles } },
  } as unknown as Parameters<typeof uploadDocPdf>[1], async () => {});
  await deliver(otherMember);
  const prevExternalFlag = process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  try {
    for (const flag of ["external", "guest", "unavailable"] as const) {
      room[flag] = true;
      const slack = context(memberAuth("waka-slack", creator, attrs("CPDF:1.2")));
      await assert.rejects(async () => tool.execute(reader, slack), /unavailable/);
      await assert.rejects(async () => publishDocTool(() => blobs, origin).execute({ title: "Report", markdown: "Body" }, slack), /unavailable/);
      await deliver(creator);
      room[flag] = false;
    }
  } finally {
    if (prevExternalFlag === undefined) delete process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
    else process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = prevExternalFlag;
  }
  assert.equal(uploadFiles.mock.callCount(), 0);
  await deliver(creator);
  assert.deepEqual(uploadFiles.mock.calls[0].arguments[0], [{
    filename: result.filename, data: Buffer.from(pdfBytes), mimeType: "application/pdf",
  }]);

  await updateDoc({ organizationId: creator.orgId, userId: creator.userId }, doc.id, { visibility: "public" });
  await assert.rejects(async () => tool.execute(reader, otherTeam), notFound);
  await assert.rejects(async () => tool.execute(reader, outsiderContext), notFound);
  const publicResult = await readDocPdf({ docId: doc.id, snapshot: version.sourceSha256, blobs }, renderer);
  assert.deepEqual(Buffer.from(publicResult.bytes), Buffer.from(pdfBytes));
  // A link shared before the reader moved to /p/ still resolves to the same Doc.
  const legacy = await tool.execute({ doc: `${origin}/docs/${doc.id}` }, context(memberAuth("waka-web", creator)));
  assert.ok("url" in legacy);
  assert.equal(new URL(legacy.url).searchParams.get("version"), "1");
  await assert.rejects(async () => tool.execute({ ...reader, version: 1 }, outsiderContext), notFound);
  assert.equal(renderer.mock.callCount(), 1);
});

function makeTinyPng(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (type: string, data: Uint8Array) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.byteLength, 0);
    return Buffer.concat([len, Buffer.from(type, "ascii"), Buffer.from(data), Buffer.alloc(4)]);
  };
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IEND", Buffer.alloc(0))]);
}

function memorySandbox(initial: Record<string, Uint8Array | string> = {}, symlinks: Record<string, string> = {}) {
  const files = new Map<string, Buffer>();
  for (const [path, value] of Object.entries(initial)) {
    files.set(path, typeof value === "string" ? Buffer.from(value) : Buffer.from(value));
  }
  const links = new Map<string, string>(Object.entries(symlinks));
  return {
    files,
    async run({ command }: { command: string }) {
      const match = /test ! -L '([^']+)' && test -f '([^']+)' && realpath -e -- '([^']+)'/.exec(command);
      if (!match) return { exitCode: 1, stdout: "", stderr: "unexpected command" };
      const target = match[1]!;
      if (links.has(target)) return { exitCode: 1, stdout: "", stderr: "symlink" };
      if (!files.has(target)) return { exitCode: 1, stdout: "", stderr: "missing" };
      return { exitCode: 0, stdout: `${target}\n`, stderr: "" };
    },
    async readFile({ path }: { path: string }) {
      const bytes = files.get(path);
      if (!bytes) return null;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
    },
    async writeFiles({ files: batch }: { files: readonly { path: string; content: Uint8Array }[] }) {
      for (const entry of batch) {
        files.set(entry.path, Buffer.from(entry.content));
      }
    },
  };
}

test("list_docs, read_doc, and publish_doc support workspace drafts, local images, attachments, version updates, warnings, and public update approval", async (t) => {
  const orgId = randomUUID();
  await db.insert(tables.organization).values({ id: orgId, name: "Full Docs team", slug: orgId });
  async function person(role: string, locale = "zh") {
    const userId = randomUUID();
    const memberId = randomUUID();
    await db.insert(tables.user).values({ id: userId, name: `User ${role}`, email: `${userId}@example.test`, locale });
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role });
    return { orgId, userId, memberId };
  }
  const [creator, peer, admin] = await Promise.all([person("member", "zh"), person("member", "en"), person("admin", "en")]);
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId)).returning().then(([row]) => requireRow(row));
    for (const p of [creator, peer, admin]) {
      await db.delete(tables.user).where(eq(tables.user.id, p.userId)).returning().then(([row]) => requireRow(row));
    }
  });

  const blobs = new MemoryBlobStore();
  const origin = "https://example.test";
  const png = makeTinyPng();
  const csv1 = Buffer.from("sku,units\nA1,42\n");
  const csv2 = Buffer.from("sku,units\nA1,99\n");
  const sandbox = memorySandbox(
    {
      "/workspace/reports/q4.md": "# Q4 经营分析\n\n![趋势图](./assets/trend.png)\n\n```mermaid\npie title 渠道\n  \"Web\": 60\n  \"Slack\": 40\n```\n",
      "/workspace/reports/assets/trend.png": png,
      "/workspace/reports/数据明细.csv": csv1,
      "/workspace/reports/补充.csv": csv2,
    },
    { "/workspace/reports/link.csv": "/etc/passwd" },
  );

  const makeCtx = (who: typeof creator, options?: { approval?: { outcome: "accepted" } }) =>
    ({
      session: { auth: { current: memberAuth("waka-web", who) } },
      getSandbox: async () => sandbox,
      abortSignal: new AbortController().signal,
      ...(options?.approval ? { approval: options.approval } : {}),
    }) as unknown as ToolContext;

  const publicOrigin = "https://share.example.test";
  t.mock.property(process, "env", { ...process.env, WAKA_DOCS_PUBLIC_ORIGIN: publicOrigin });
  const publish = publishDocTool(() => blobs, origin);
  const list = listDocsTool(origin);
  const read = readDocTool(() => blobs, origin);

  // P0: tool description teaches the model Mermaid chart types.
  for (const token of ["xychart-beta", "sankey-beta", "quadrantChart", "radar-beta", "treemap-beta", "flowchart", "sequenceDiagram"]) {
    assert.ok(publish.description.includes(token), `publish_doc description should mention ${token}`);
  }

  // Pre-write path escape surfaces the workspace boundary error directly (never WRITE_UNKNOWN).
  await assert.rejects(
    async () =>
      publish.execute(
        { title: "Escape", markdownPath: "../outside.md" },
        makeCtx(creator),
      ),
    (error: unknown) =>
      error instanceof Error &&
      /within the session workspace/i.test(error.message) &&
      !/Could not confirm Doc publication|outcome is unknown/i.test(error.message),
  );

  // Symlink attachments are refused without reporting WRITE_UNKNOWN.
  await assert.rejects(
    async () =>
      publish.execute(
        { title: "Bad link", markdownPath: "reports/q4.md", attachments: [{ path: "reports/link.csv", name: "link.csv" }] },
        makeCtx(creator),
      ),
    /missing or unreadable/i,
  );
  await assert.rejects(
    async () => publish.execute({
      title: "Same name", markdownPath: "reports/q4.md",
      attachments: ["数据明细", "数据明细.CSV"].map(name => ({ path: "reports/数据明细.csv", name })),
    }, makeCtx(creator)),
    /different name/,
  );

  // Create from markdownPath with local image, Mermaid diagram, and downloadable attachment.
  const v1 = await publish.execute(
    { title: "Q4 经营分析", markdownPath: "reports/q4.md", attachments: [{ path: "reports/数据明细.csv", name: "数据明细.csv" }] },
    makeCtx(creator),
  );
  assert.ok("docId" in v1);
  assert.equal(v1.version, 1);
  assert.equal(v1.changed, true);
  assert.equal(v1.visibility, "team");
  assert.equal(v1.url, `${origin}/p/${v1.docId}`);
  assert.deepEqual(v1.attachments, [{ name: "数据明细.csv", size: csv1.byteLength }]);
  assert.ok(v1.warnings?.some((w: string) => /Mermaid syntax is checked by the reader/.test(w)));

  const html1 = Buffer.from((await readDocHtml({ docId: v1.docId, userId: creator.userId, blobs })).bytes).toString("utf8");
  assert.match(html1, /<img src="data:image\/png;base64,/);
  assert.ok(html1.includes('id="doc-attachments"'));
  assert.ok(html1.includes(encodeURIComponent("数据明细.csv")));
  const openedAttachment = await openDocAttachment({ docId: v1.docId, userId: peer.userId, name: "数据明细.csv", blobs });
  assert.equal(openedAttachment.size, csv1.byteLength);

  // list_docs finds the created Doc by title substring.
  const listed = await list.execute({ query: "经营分析" }, makeCtx(peer));
  assert.ok("items" in listed);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0]?.docId, v1.docId);
  assert.equal(listed.items[0]?.url, v1.url);
  assert.equal(listed.items[0]?.version, 1);
  assert.equal(listed.items[0]?.canManage, false);

  // read_doc checks out source.md, assets/trend.png, and attachments/数据明细.csv into a unique draft dir.
  const draft = await read.execute({ docId: v1.docId }, makeCtx(creator));
  assert.ok("path" in draft);
  assert.equal(draft.docId, v1.docId);
  assert.equal(draft.url, v1.url);
  assert.equal(draft.version, 1);
  assert.equal(draft.currentVersion, 1);
  assert.equal(draft.canManage, true);
  assert.equal(draft.assets.length, 1);
  assert.equal(draft.attachments.length, 1);
  assert.ok(sandbox.files.has(draft.path));
  assert.ok(sandbox.files.has(draft.assets[0]!.path));
  assert.ok(sandbox.files.has(draft.attachments[0]!.path));

  // Unchanged update produces no new version and carries forward attachments.
  const unchanged = await publish.execute(
    { docId: v1.docId, expectedVersion: 1, markdownPath: draft.path },
    makeCtx(creator),
  );
  assert.ok("docId" in unchanged);
  assert.equal(unchanged.version, 1);
  assert.equal(unchanged.changed, false);
  assert.deepEqual(unchanged.attachments, [{ name: "数据明细.csv", size: csv1.byteLength }]);

  // Team-only update skips approval and carries forward attachments when omitted.
  sandbox.files.set(draft.path, Buffer.from(`${sandbox.files.get(draft.path)!.toString("utf8")}\n新增结论。\n`));
  const approval = publish.approval;
  assert.ok(approval && typeof approval === "object" && typeof approval.request === "function");
  const creatorAuth = memberAuth("waka-web", creator);
  const peerAuth = memberAuth("waka-web", peer);
  assert.equal(
    await approval.request({
      callId: "c-team",
      toolInput: { docId: v1.docId, expectedVersion: 1, markdownPath: draft.path },
      session: { auth: { current: creatorAuth } },
    } as never),
    "not-applicable",
  );
  const v2 = await publish.execute(
    { docId: v1.docId, expectedVersion: 1, markdownPath: draft.path },
    makeCtx(creator),
  );
  assert.ok("docId" in v2);
  assert.equal(v2.docId, v1.docId);
  assert.equal(v2.url, v1.url);
  assert.equal(v2.version, 2);
  assert.equal(v2.changed, true);
  assert.deepEqual(v2.attachments, [{ name: "数据明细.csv", size: csv1.byteLength }]);

  // Peer cannot update; stale expectedVersion is denied before approval.
  const peerDecision = await approval.request({
    callId: "c-peer",
    toolInput: { docId: v1.docId, expectedVersion: 2, markdown: "# Hijack" },
    session: { auth: { current: peerAuth } },
  } as never);
  assert.equal(typeof peerDecision, "object");
  assert.equal((peerDecision as { type: string }).type, "denied");

  const staleDecision = await approval.request({
    callId: "c-stale",
    toolInput: { docId: v1.docId, expectedVersion: 1, markdown: "# Stale" },
    session: { auth: { current: creatorAuth } },
  } as never);
  assert.equal(typeof staleDecision, "object");
  assert.equal((staleDecision as { type: string }).type, "denied");

  // Make Doc public -> updating now requires requesting member's approval.
  await updateDoc({ organizationId: orgId, userId: creator.userId }, v1.docId, { visibility: "public" });
  const publicReq = await approval.request({
    callId: "c-public",
    toolInput: { docId: v1.docId, expectedVersion: 2, markdownPath: draft.path, attachments: [{ path: "reports/补充.csv", name: "Q4: 补充数据" }] },
    session: { auth: { current: creatorAuth } },
  } as never);
  assert.equal(publicReq, "user-approval");

  assert.ok(typeof approval.prompt === "function");
  const promptText = approval.prompt({
    callId: "c-public",
    input: { docId: v1.docId, expectedVersion: 2, markdownPath: draft.path, attachments: [{ path: "reports/补充.csv", name: "Q4: 补充数据" }] },
  } as never);
  assert.match(promptText, /Q4 经营分析/);
  assert.match(promptText, /v2/);
  assert.match(promptText, /公开链接会立即显示新版本/);

  assert.ok(typeof approval.response === "function");
  assert.equal(
    (await approval.response({ request: { principal: creatorAuth }, response: { principal: creatorAuth } } as never)).status,
    "allowed",
  );
  assert.equal(
    (await approval.response({ request: { principal: creatorAuth }, response: { principal: peerAuth } } as never)).status,
    "rejected",
  );

  // Defense-in-depth: executing an unapproved update on a public Doc fails closed with visibility_conflict.
  await assert.rejects(
    async () =>
      publish.execute(
        { docId: v1.docId, expectedVersion: 2, markdownPath: draft.path, attachments: [{ path: "reports/补充.csv", name: "Q4: 补充数据" }] },
        makeCtx(creator),
      ),
    /sharing visibility changed to public/i,
  );

  // Approved updates keep the public reader URL.
  const v3 = await publish.execute(
    { docId: v1.docId, expectedVersion: 2, markdownPath: draft.path, attachments: [{ path: "reports/补充.csv", name: "Q4: 补充数据" }] },
    makeCtx(creator, { approval: { outcome: "accepted" } }),
  );
  assert.ok("docId" in v3);
  assert.equal(v3.version, 3);
  assert.equal(docAttachmentName("Acme Inc.", "outputs/leads.csv"), "Acme Inc.csv");
  assert.equal(v3.changed, true);
  assert.equal(v3.visibility, "public");
  assert.equal(v3.url, `${publicOrigin}/p/${v1.docId}`);
  const sharedList = await list.execute({ query: "经营分析" }, makeCtx(peer));
  assert.ok("items" in sharedList);
  assert.equal(sharedList.items[0]?.url, v3.url);
  const sharedRead = await read.execute({ docId: v1.docId }, makeCtx(creator));
  assert.ok("url" in sharedRead);
  assert.equal(sharedRead.url, v3.url);
  // Readers get the given name, made safe, with the file's extension.
  assert.deepEqual(v3.attachments, [{ name: "Q4- 补充数据.csv", size: csv2.byteLength }]);

  // Passing attachments: [] removes all attachments on v4.
  const v4 = await publish.execute(
    { docId: v1.docId, expectedVersion: 3, markdownPath: draft.path, attachments: [] },
    makeCtx(admin, { approval: { outcome: "accepted" } }),
  );
  assert.ok("docId" in v4);
  assert.equal(v4.version, 4);
  assert.equal(v4.changed, true);
  assert.deepEqual(v4.attachments, []);

  // External Slack turns (hasSlackReview) reject list_docs, read_doc, and existing-Doc updates without touching stored Docs.
  const { attrs: slackAttrs } = await slackRoomFixture(t, orgId, { USENDER: `${creator.userId}@example.test` });
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, creator.userId));
  const slackSessionId = randomUUID();
  const slackTurnId = randomUUID();
  await markExternalSlackTurn(orgId, slackSessionId, slackTurnId, creator.userId);
  const externalSlackAuth = memberAuth("waka-slack", creator, slackAttrs("CEXT:1.2"));
  const externalSlackCtx = {
    session: { id: slackSessionId, turn: { id: slackTurnId }, auth: { current: externalSlackAuth } },
    getSandbox: async () => sandbox,
    abortSignal: new AbortController().signal,
  } as unknown as ToolContext;

  await assert.rejects(async () => list.execute({}, externalSlackCtx), /Team resources are unavailable/);
  await assert.rejects(async () => read.execute({ docId: v1.docId }, externalSlackCtx), /Team resources are unavailable/);
  const extUpdateDecision = await approval.request({
    callId: "c-ext-update",
    toolInput: { docId: v1.docId, expectedVersion: 4, markdown: "# External edit" },
    session: { id: slackSessionId, turn: { id: slackTurnId }, auth: { current: externalSlackAuth } },
    turn: { id: slackTurnId },
  } as never);
  assert.equal(typeof extUpdateDecision, "object");
  assert.equal((extUpdateDecision as { type: string }).type, "denied");
  await assert.rejects(
    async () =>
      publish.execute(
        { docId: v1.docId, expectedVersion: 4, markdown: "# External edit" },
        { ...externalSlackCtx, approval: { outcome: "accepted" } } as unknown as ToolContext,
      ),
    /Team resources are unavailable/,
  );
  // Creating a brand-new Doc in an external Slack turn still works and stages for DM review.
  const staged = await publish.execute(
    { title: "External Brief", markdown: "# Draft for external thread" },
    externalSlackCtx,
  );
  assert.ok("docId" in staged);
  assert.notEqual(staged.docId, v1.docId);
  // The existing Doc remains untouched at v4.
  assert.equal((await readDoc({ docId: v1.docId, userId: creator.userId })).currentVersion, 4);
});
