import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, ensureChat, readDocPdf, tables, updateDoc, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { scheduledToolsContext } from "../lib/scheduled-tools-fixture";
import { placeholderEmail } from "../lib/slack-member";
import { slackWorkspace } from "../lib/slack-room-fixture";
import { memberAuth, whatsappAuth } from "../lib/whatsapp-auth";
import { deleteDocTool, exportDocPdfTool, listDocsTool, publishDocTool, readDocTool } from "./docs";

after(() => db.$client.end());

const report = { title: "Weekly report", markdown: "Summary" };

function publisher() {
  const blobs = new MemoryBlobStore();
  const tool = publishDocTool(() => blobs, "https://example.test");
  return async (ctx: unknown, input: Parameters<typeof tool.execute>[0] = report) => {
    const result = await tool.execute(input, ctx as ToolContext);
    assert.ok("docId" in result);
    return result;
  };
}

test("publish_doc flags a Slack-only requester only while the Doc is team-only", async t => {
  const { userId, orgId, makeContext } = await slackWorkspace(t);
  const ctx = makeContext("CPUBLIC");
  const email = placeholderEmail(ctx.channel.metadata.teamId, "USENDER");
  await db.update(tables.user).set({ email, emailVerified: false }).where(eq(tables.user.id, userId));
  const publish = publisher();
  const result = await publish(ctx);
  assert.equal(result.visibility, "team");
  assert.equal(result.requesterCannotOpenTeamDoc, true);

  await updateDoc({ organizationId: orgId, userId }, result.docId, { visibility: "public" });
  const shared = await publish({ ...ctx, approval: { outcome: "accepted" } },
    { docId: result.docId, expectedVersion: result.version, markdown: "Update" });
  assert.equal(shared.visibility, "public");
  assert.ok(!("requesterCannotOpenTeamDoc" in shared));
});

test("publish_doc recognizes a WhatsApp placeholder requester", async t => {
  const member = await slackWorkspace(t);
  const waUserId = `5511${randomInt(100_000_000, 1_000_000_000)}`;
  const teamNumber = "15550001111";
  Object.assign(process.env, { WHATSAPP_PHONE_NUMBER_ID: "123", WHATSAPP_DISPLAY_NUMBER: teamNumber,
    WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test" });
  await db.update(tables.user).set({ email: `${member.userId}@whatsapp.invalid`, emailVerified: false })
    .where(eq(tables.user.id, member.userId));
  await db.insert(tables.whatsappBinding).values({ memberId: member.memberId, waUserId, boundAt: new Date(), teamNumber });
  const current = whatsappAuth(member, { waUserId });
  const publish = publisher();
  const result = await publish({ session: { auth: { current } } });
  assert.equal(result.requesterCannotOpenTeamDoc, true);
});

test("Slack visitors can return to their own Docs in this channel and only read a shared public page", async t => {
  const { orgId, userId, memberId, makeContext, room } = await slackWorkspace(t);
  process.env.FLAGS = "";
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  room.external = true;
  const base = makeContext("CPUBLIC");
  const teamId = base.channel.metadata.teamId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId,
    slackTeamId: teamId,
    slackChannelId: "CPUBLIC",
    allowExternalPrompt: true,
    threadReplyMode: "auto",
  });
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId, slackTeamId: teamId, slackChannelId: "COTHER", allowExternalPrompt: true, threadReplyMode: "auto",
  });
  const writes: Uint8Array[] = [];
  function visitor(slackUserId = "UEXTERNAL", channel = "CPUBLIC", ts = "123.456") {
    const current = memberAuth("waka-slack", { orgId, userId: null, memberId: null }, {
      slackTeamId: teamId, slackThreadId: channel + ":" + ts, slackUserId, slackExternalSender: "true",
    });
    return { ...base, session: { ...base.session, auth: { current, initiator: current } },
      getSandbox: async () => ({ run: async () => ({ exitCode: 0 }), writeFiles: async ({ files }: { files: { content: Uint8Array }[] }) => {
        for (const file of files) writes.push(file.content);
      } }),
    } as unknown as ToolContext;
  }
  const blobs = new MemoryBlobStore();
  const origin = "https://example.test";
  const member = base as unknown as ToolContext;
  const publish = publishDocTool(() => blobs, origin);
  const list = listDocsTool(origin);
  const read = readDocTool(() => blobs, origin);
  const pdf = exportDocPdfTool(() => blobs, input => readDocPdf(input, async () => Buffer.from("PDF")), origin);
  const saved = await publish.execute(report, member);
  assert.ok("docId" in saved);
  const external = visitor();
  const own = await publish.execute({ ...report, title: "Visitor" }, external);
  assert.ok("docId" in own);
  const { docId } = own;
  const change = { docId, expectedVersion: 1, markdown: "Revised" };
  const denied = /not_found/;
  await assert.rejects(async () => list.execute({}, external), denied);
  await assert.rejects(async () => pdf.execute({ doc: report.title }, external), denied);
  await assert.rejects(async () => read.execute({ docId: saved.docId }, external), denied);
  for (const other of [visitor("UOTHER"), visitor("UEXTERNAL", "COTHER")]) {
    await assert.rejects(async () => read.execute({ docId, version: 1 }, other), denied);
    await assert.rejects(async () => publish.execute(change, other), denied);
    await assert.rejects(async () => publish.execute({ ...change, attachments: [] }, other), denied);
    await assert.rejects(async () => pdf.execute({ doc: docId }, other), denied);
  }
  assert.equal(writes.length, 0);
  const again = visitor("UEXTERNAL", "CPUBLIC", "456.789");
  await assert.rejects(async () => read.execute({ docId: own.url }, visitor("UOTHER")), denied);
  const opened = await read.execute({ docId: own.url }, again);
  assert.ok("canManage" in opened && opened.canManage);
  assert.equal(Buffer.from(writes[0]).toString(), report.markdown);
  const changed = await publish.execute(change, again);
  assert.ok("version" in changed && changed.version === 2);
  assert.ok("url" in await pdf.execute({ doc: docId }, again));
  const visible = await list.execute({}, member);
  assert.ok("items" in visible && visible.items.length === 2);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, memberId));
  await updateDoc({ organizationId: orgId, userId }, docId, { visibility: "public" });
  const published = await read.execute({ docId }, again);
  assert.ok("canManage" in published && !published.canManage);
  assert.equal(Buffer.from(writes.at(-1)!).toString(), "Revised");
  const byLink = await read.execute({ docId: own.url }, again);
  assert.ok("canManage" in byLink && !byLink.canManage);
  assert.equal(Buffer.from(writes.at(-1)!).toString(), "Revised");
  const publicVisitor = await read.execute({ docId: own.url }, visitor("UOTHER"));
  assert.ok("canManage" in publicVisitor && !publicVisitor.canManage);
  assert.match(Buffer.from(writes.at(-1)!).toString(), /<p>Revised<\/p>/);
  assert.ok("url" in await pdf.execute({ doc: own.url }, again));
  await assert.rejects(async () => publish.execute({ ...change, expectedVersion: 2 }, again), /Only the Doc creator or a workspace admin can update this Doc/);
  await updateDoc({ organizationId: orgId, userId }, docId, { visibility: "specific", sharedMemberIds: [memberId] });
  await assert.rejects(async () => read.execute({ docId }, again), denied);
  await assert.rejects(async () => publish.execute({ ...change, expectedVersion: 2 }, again), denied);
  await assert.rejects(async () => pdf.execute({ doc: docId }, again), denied);
  await updateDoc({ organizationId: orgId, userId }, docId, { visibility: "team" });
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, docId));
  await assert.rejects(async () => read.execute({ docId }, again), denied);
  await assert.rejects(async () => publish.execute({ ...change, expectedVersion: 2 }, again), denied);
  await updateDoc({ organizationId: orgId, userId }, saved.docId, { visibility: "public" });
  const openedLink = await read.execute({ docId: saved.url }, external);
  assert.ok("canManage" in openedLink && !openedLink.canManage);
  assert.match(Buffer.from(writes.at(-1)!).toString(), /Summary/);
  await assert.rejects(async () => read.execute({ docId: saved.docId }, external), denied);
  await assert.rejects(async () => read.execute({ docId: saved.url, version: 1 }, external), denied);
  await assert.rejects(async () => publish.execute({ ...change, docId: saved.docId }, external), denied);
  await assert.rejects(async () => pdf.execute({ doc: saved.url }, external), denied);
});

test("only non-web schedules check the whole team for members without console access", async t => {
  const member = await slackWorkspace(t);
  const { orgId, memberId, userId, makeContext } = member;
  const publish = publisher();
  const slack = makeContext("CPUBLIC");
  async function scheduled(platform: "web" | "slack") {
    const threadId = platform === "web" ? webThreadId(memberId) : "CPUBLIC:123.456";
    const chat = await ensureChat({ organizationId: orgId, platform, channelId: threadId,
      chatType: platform === "web" ? "p2p" : "group", threadRootId: memberId });
    const turnId = randomUUID(), segmentId = randomUUID();
    const common = { organizationId: orgId, chatId: chat.id, turnId, parts: [] };
    await db.insert(tables.message).values([
      { ...common, id: turnId, role: "user", createdByUserId: userId },
      { ...common, id: segmentId, role: "assistant", status: "unknown" },
    ]);
    const current = memberAuth(platform === "web" ? "waka-web" : "waka-slack",
      { orgId, userId: null, memberId: null }, { threadId, scheduledSegmentId: segmentId,
        scheduledOccurrenceId: randomUUID(), scheduledVisibility: "org", scheduledRecipientMemberId: memberId,
        ...(platform === "slack" ? { slackTeamId: slack.channel.metadata.teamId } : { webThreadId: threadId }) });
    return publish({ session: { auth: { current } } });
  }

  assert.ok(!("requesterCannotOpenTeamDoc" in await scheduled("slack")));
  const peer = await makeTestUser();
  t.after(() => dropTestUsers([peer]));
  await makeTestMember(orgId, peer);
  for (const domain of ["slack.invalid", "WHATSAPP.INVALID"]) {
    await db.update(tables.user).set({ email: `${peer}@${domain}` }).where(eq(tables.user.id, peer));
    assert.equal((await scheduled("slack")).requesterCannotOpenTeamDoc, true);
  }
  assert.ok(!("requesterCannotOpenTeamDoc" in await scheduled("web")));
  const web = memberAuth("waka-web", member);
  for (const ctx of [slack, { session: { auth: { current: web } } }]) {
    const result = await publish(ctx);
    assert.equal(result.visibility, "team");
    assert.ok(!("requesterCannotOpenTeamDoc" in result));
  }
});

test("personal tasks update a private interactive Doc at the same link with grants intact", async t => {
  const owner = await slackWorkspace(t);
  const { orgId, userId } = owner;
  const peer = await makeTestUser(), other = await makeTestUser();
  t.after(() => dropTestUsers([peer, other]));
  for (const id of [peer, other]) await makeTestMember(orgId, id);
  const store = new MemoryBlobStore(), origin = "https://example.test";
  const publish = publishDocTool(() => store, origin), read = readDocTool(() => store, origin);
  const html = "<html><select></select><script>document.title='Report'</script></html>";
  const files = new Map([["/workspace/report.htm", Buffer.from(html)]]);
  const sandbox = {
    run: async () => ({ exitCode: 0, stdout: "/workspace/report.htm\n" }),
    readFile: async () => new Response(html).body,
    writeFiles: async ({ files: entries }: { files: { path: string; content: Uint8Array }[] }) => {
      for (const file of entries) files.set(file.path, Buffer.from(file.content));
    },
  };
  const context = (id: string = userId, attrs = {}) => ({
    session: { auth: { current: memberAuth("waka-web", { orgId, userId: id, memberId: `m-${orgId}-${id}` }, attrs) } },
    getSandbox: async () => sandbox,
  }) as unknown as ToolContext;
  const execute = async (input: Parameters<typeof publish.execute>[0], ctx = context()) => {
    const result = await publish.execute(input, ctx);
    assert.ok("docId" in result);
    return result;
  };
  const title = "Status";
  await assert.rejects(execute({ title, html, markdown: "Extra" }), /exactly one/);
  await assert.rejects(execute({ title, htmlPath: "report.md" }), /htmlPath/);
  for (const tag of ['<img src="https://example.org">', '<script src="//example.org"></script>']) {
    await assert.rejects(execute({ title, html: "<html>" + tag + "</html>" }), /self-contained/);
  }
  await assert.rejects(execute({ title, html, visibility: "specific", sharedWith: ["test"] }), /Ambiguous/);
  await assert.rejects(execute({ title, html, visibility: "specific", sharedWith: ["missing@example.test"] }), /No active/);
  await assert.rejects(execute({ title, html, visibility: "private", sharedWith: [peer] }), /no additional/);
  const events = captureProductEvents(t);
  const privateDoc = await execute({ title, html, visibility: "private" });
  assert.equal(privateDoc.visibility, "specific");
  const first = await execute({ title, htmlPath: "report.htm", visibility: "specific", sharedWith: [peer, peer + "@test.waka.invalid"] });
  for (let i = 0; i < 2; i++) {
    const event = await events.next();
    assert.equal(event.event, "waka_artifact_created");
    assert.equal(event.properties.visibility, "specific");
    assert.equal(event.properties.source_format, "html");
    assert.doesNotMatch(JSON.stringify(event), /Status|report\.htm|@test\.waka/);
  }
  const { docId } = first;
  const list = await listDocsTool(origin).execute({}, context(peer));
  assert.ok("items" in list);
  assert.deepEqual(list.items.map(d => d.docId), [docId]);
  await assert.rejects(async () => read.execute({ docId }, context(other)), /not_found/);
  const { ctx } = await scheduledToolsContext(owner, "web", "personal");
  const scheduled = { ...ctx, getSandbox: async () => sandbox } as unknown as ToolContext;
  const draft = await read.execute({ docId }, scheduled);
  assert.ok("format" in draft);
  assert.equal(draft.format, "html");
  assert.deepEqual(draft.sharedWith, [peer + "@test.waka.invalid"]);
  assert.match(draft.path, /source\.html$/);
  assert.equal(files.get(draft.path)?.toString(), html);
  const update = { docId, expectedVersion: 1, html: html.replace("Report", "Updated") };
  const approval = publish.approval;
  assert.ok(approval && typeof approval === "object");
  assert.equal(await approval.request({ session: scheduled.session, toolInput: update } as never), "not-applicable");
  const second = await execute(update, scheduled);
  assert.equal(second.url, first.url);
  assert.equal(second.visibility, "specific");
  const granted = await read.execute({ docId }, context(peer));
  assert.ok("version" in granted);
  assert.equal(granted.version, 2);
  assert.equal(granted.canManage, false);
  await assert.rejects(execute({ ...update, visibility: "team" }, scheduled), /preserve access/);
  owner.room.external = true;
  await assert.rejects(execute({ title, html, visibility: "specific", sharedWith: [peer] },
    owner.makeContext("CPUBLIC") as unknown as ToolContext), /internal member chat/);
  await events.none();
});

test("group chats and team schedules cannot use the admin creator's private Docs", async t => {
  const owner = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, owner.memberId));
  const publish = publisher();
  const { docId } = await publish(owner.makeContext("DDM"), { ...report, visibility: "private" });
  const { ctx } = await scheduledToolsContext(owner, "web", "org");
  const group = owner.makeContext("CPUBLIC");
  for (const chat of [ctx, group]) {
    const context = chat as unknown as ToolContext;
    const result = await listDocsTool("https://example.test").execute({}, context);
    assert.ok("items" in result);
    assert.deepEqual(result.items, []);
    await assert.rejects(async () => readDocTool(() => new MemoryBlobStore(), "https://example.test")
      .execute({ docId }, context), /not_found/);
    await assert.rejects(publish(chat, { docId, expectedVersion: 1, markdown: "Updated" }), /not_found/);
  }
  const approval = deleteDocTool().approval;
  assert.ok(approval && typeof approval === "object");
  assert.deepEqual(await approval.request({ session: group.session, toolInput: { docId } } as never),
    { type: "denied", reason: "The Doc could not be found in this team." });
});

test("publish_doc rejects unverified external links in research sessions and succeeds once fixed", async t => {
  const owner = await slackWorkspace(t);
  const blobs = new MemoryBlobStore();
  const researchCalls = [
    {
      name: "web_search",
      state: "completed" as const,
      input: { query: "notion ambassador program" },
      output: { results: [{ url: "https://www.notion.so/ambassadors" }] },
    },
  ];
  const tool = publishDocTool(() => blobs, "https://example.test", researchCalls);
  const ctx = owner.makeContext("DDM") as unknown as ToolContext;
  await assert.rejects(
    async () => tool.execute(
      {
        title: "Notion Ambassadors",
        markdown: "Official: [Notion](https://www.notion.so/ambassadors). Extra: [First Round](https://review.firstround.com/invented-article).",
      },
      ctx,
    ),
    /Cannot publish Doc[\s\S]*review\.firstround\.com\/invented-article/,
  );
  const published = await tool.execute(
    {
      title: "Notion Ambassadors",
      markdown: "Official: [Notion](https://www.notion.so/ambassadors).",
    },
    ctx,
  );
  assert.ok("docId" in published);
});

test("revoking specific-people access immediately hides the Doc from list_docs and read_doc", async t => {
  const owner = await slackWorkspace(t);
  const { orgId, userId } = owner;
  const reader = await makeTestUser(), outsider = await makeTestUser();
  t.after(() => dropTestUsers([reader, outsider]));
  await makeTestMember(orgId, reader);
  await makeTestMember(orgId, outsider);

  const store = new MemoryBlobStore(), origin = "https://example.test";
  const publish = publishDocTool(() => store, origin);
  const read = readDocTool(() => store, origin);
  const list = listDocsTool(origin);
  const ctxFor = (id: string) => ({
    session: { auth: { current: memberAuth("waka-web", { orgId, userId: id, memberId: `m-${orgId}-${id}` }) } },
    getSandbox: async () => ({ writeFiles: async () => {} }),
  }) as unknown as ToolContext;

  const published = await publish.execute(
    { title: "Restricted Brief", markdown: "Confidential margin 199", visibility: "specific", sharedWith: [reader] },
    ctxFor(userId),
  );
  assert.ok("docId" in published);
  const { docId } = published;

  const readerBefore = await list.execute({}, ctxFor(reader));
  assert.ok("items" in readerBefore);
  assert.deepEqual(readerBefore.items.map(d => d.docId), [docId]);
  const readerRead = await read.execute({ docId }, ctxFor(reader));
  assert.ok("docId" in readerRead);

  const outsiderList = await list.execute({}, ctxFor(outsider));
  assert.ok("items" in outsiderList);
  assert.deepEqual(outsiderList.items, []);
  await assert.rejects(async () => read.execute({ docId }, ctxFor(outsider)), /not_found/);

  await updateDoc({ organizationId: orgId, userId }, docId, { visibility: "specific", sharedMemberIds: [] });

  const readerAfter = await list.execute({}, ctxFor(reader));
  assert.ok("items" in readerAfter);
  assert.deepEqual(readerAfter.items, []);
  await assert.rejects(async () => read.execute({ docId }, ctxFor(reader)), /not_found/);
});
