import assert from "node:assert/strict";
import { after, test } from "node:test";

import cuid from "cuid";
import { eq, sql } from "drizzle-orm";

import { webThreadId } from "./chat";
import { db, transaction } from "./client";
import { copyMemberFiles, mergeMember } from "./member-merge";
import { activityItem, chatParticipant, chatStateCache, chatStateLists, customApi, mcpServer, member } from "./schema";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestSession, makeTestUser, MemoryObjectStore, seedWebConversation, webConversation } from "./testing";

after(async () => { await db.$client.end(); });

test("every reference to a user or membership is merged or has a reason not to be", async () => {
  const rows = await db.execute<{ reference: string }>(sql`
    SELECT c.conrelid::regclass::text || '.' || a.attname AS reference
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'f' AND c.confrelid IN ('"user"'::regclass, 'member'::regclass)
  `, "objects");
  // mergeMember moves these.
  const merged = ["activity_item.organizationId", "activity_item.userId", "chat_participant.addedByUserId", "chat_participant.memberId", "browser_sign_in.organizationId", "browser_sign_in.userId", "connection.connectedByUserId", "connection.ownerMemberId", "connection_member_access.grantedByUserId", "connection_member_access.memberId",
    "custom_api.createdByUserId", "custom_api.ownerMemberId", "doc.createdByUserId", "doc_member_access.grantedByUserId", "doc_member_access.memberId", "doc_version.createdByUserId", "doc_version_source.memberId", "event_handler.createdByUserId", "event_source.createdByUserId", "event_source.ownerMemberId",
    "mcp_server.createdByUserId", "mcp_server.ownerMemberId", "member.userId", "message.createdByUserId", "reminder.createdByUserId", "reminder_occurrence.triggeredByUserId", "reminder_tool_consent.approvedByUserId", "reminder_tool_consent.organizationId", "skill_submission.createdByUserId"];
  // A Teams-only account that never signed in has none of these: they need a session, an admin or a linked phone.
  // Early access claims require a verified applicant email and team creation; placeholder Teams accounts cannot claim.
  const absent = ["account.userId", "session.userId", "invitation.inviterId", "proactive_routine_state.pausedByUserId", "slack_channel_policy.updated_by_user_id",
    "service_tool_policy.updatedByUserId", "early_access_application.claimedUserId",
    "slack_connection.createdById", "teams_connection.createdById", "imessage_binding.memberId", "telegram_binding.memberId", "whatsapp_binding.memberId", "skill_submission.decidedByUserId"];
  assert.deepEqual(rows.map(row => row.reference.replaceAll('"', "")).sort(), [...merged, ...absent].sort(),
    "Move the new reference in mergeMember, or list it here as absent with the reason");
});

test("merging moves the conversations about jobs and goals, and the target keeps its own about the same task", async () => {
  const orgId = await makeTestOrg();
  const [from, to] = [await makeTestUser(), await makeTestUser()].map(userId => ({ userId, memberId: `m-${orgId}-${userId}` }));
  const [moved, shared, own, goal] = [cuid(), cuid(), cuid(), "goal-" + cuid()];
  try {
    for (const { userId } of [from, to]) await makeTestMember(orgId, userId);
    for (const id of [moved, shared, goal]) await seedWebConversation(orgId, from.memberId, id, "from Teams");
    for (const id of [shared, own]) await seedWebConversation(orgId, to.memberId, id, "from the web");
    const [incoming, plan, kept] = [await webConversation(from.memberId, moved), await webConversation(from.memberId, goal), await webConversation(to.memberId, shared)];
    await transaction(tx => mergeMember(tx, { organizationId: orgId, from, to }));
    assert.deepEqual([await webConversation(to.memberId, moved), await webConversation(to.memberId, goal)], [incoming, plan]);
    assert.deepEqual([await webConversation(to.memberId, shared), await webConversation(to.memberId, own)], [kept, kept]);
    // The row with its charges and runs stays, as for any chat that both have.
    assert.deepEqual([await webConversation(from.memberId, moved), await webConversation(from.memberId, goal), await webConversation(from.memberId, shared)], [[], [], ["chat"]]);
  } finally {
    await dropTestOrgs([orgId]);
    await dropTestUsers([from.userId, to.userId]);
  }
});

test("merging takes the main chat along, and joins it to one the target already has", async (t) => {
  const orgId = await makeTestOrg(), elsewhere = await makeTestOrg();
  const [from, to, colleague, newcomer] = [await makeTestUser(), await makeTestUser(), await makeTestUser(), await makeTestUser()];
  t.after(async () => { await dropTestOrgs([orgId, elsewhere]); await dropTestUsers([from, to, colleague, newcomer]); });
  const memberOf = (userId: string, organizationId = orgId) => ({ userId, memberId: `m-${organizationId}-${userId}` });
  for (const userId of [from, to, colleague, newcomer]) await makeTestMember(orgId, userId);
  await makeTestMember(elsewhere, from);
  const say = async (userId: string, text: string) => {
    const thread = webThreadId(memberOf(userId).memberId);
    await db.insert(chatStateLists).values({ keyPrefix: "web", listKey: "msg-history:" + thread, value: text });
    await db.insert(chatStateCache).values({ keyPrefix: "web", cacheKey: `uploads:${text}:${thread}`, value: text });
  };
  const said = async (userId: string) => (await db.query.chatStateLists
    .findMany({ where: { listKey: "msg-history:" + webThreadId(memberOf(userId).memberId) }, orderBy: { seq: "asc" } })).map(({ value }) => value);

  await seedWebConversation(orgId, memberOf(from).memberId, undefined, "from Teams");
  await say(from, "one");
  await seedWebConversation(orgId, memberOf(colleague).memberId);
  await seedWebConversation(elsewhere, memberOf(from, elsewhere).memberId);
  const [whole, others, other] = [await webConversation(memberOf(from).memberId), await webConversation(memberOf(colleague).memberId),
    await webConversation(memberOf(from, elsewhere).memberId)];
  await transaction(tx => mergeMember(tx, { organizationId: orgId, from: memberOf(from), to: memberOf(to) }));
  assert.deepEqual([await webConversation(memberOf(to).memberId), await webConversation(memberOf(from).memberId)], [whole, ["chat"]], "the old ID stays findable for team deletion");

  await seedWebConversation(orgId, memberOf(newcomer).memberId, undefined, "from the web");
  await say(to, "two");
  await say(newcomer, "three");
  const [mine, theirs] = [await webConversation(memberOf(newcomer).memberId), await webConversation(memberOf(to).memberId)];
  await transaction(tx => mergeMember(tx, { organizationId: orgId, from: memberOf(to), to: memberOf(newcomer) }));
  assert.deepEqual(await said(newcomer), ["from Teams", "one", "from the web", "two", "three"]);
  // Each message keeps its files. What a chat has only once stays the target's.
  const joined = theirs.filter(found => found.startsWith("history ") || /^uploads (one|two)$/.test(found));
  assert.equal(joined.length, 5);
  assert.deepEqual(await webConversation(memberOf(newcomer).memberId), [...mine, ...joined].sort());
  assert.deepEqual(await webConversation(memberOf(to).memberId), ["chat"], "only the row with its charges and runs");
  assert.deepEqual([await webConversation(memberOf(colleague).memberId), await webConversation(memberOf(from, elsewhere).memberId)], [others, other]);
});

test("copying personal files keeps both versions, can be repeated and leaves later writes", async () => {
  const objects = new MemoryObjectStore();
  const put = (user: string, path: string, text: string) => objects.put(`org/member/${user}/${path}`, Buffer.from(text));
  await put("old", "same.txt", "same");
  await put("old", "notes.txt", "old notes");
  await put("new", "same.txt", "same");
  await put("new", "notes.txt", "new notes");
  await put("new", "from-teams/notes.txt", "earlier notes");
  await copyMemberFiles(objects, "org", "old", "new", "from-teams");
  const cleanUp = await copyMemberFiles(objects, "org", "old", "new", "from-teams");
  await put("old", "same.txt", "written meanwhile");
  await cleanUp();
  const files: Record<string, string> = {};
  for await (const { key } of objects.list("org/")) files[key.slice("org/member/".length)] = Buffer.from((await objects.get(key))!.bytes).toString();
  assert.deepEqual(files, {
    "new/same.txt": "same", "new/notes.txt": "new notes", "new/from-teams/notes.txt": "earlier notes",
    "new/from-teams/from-teams/notes.txt": "old notes", "old/same.txt": "written meanwhile",
  });
});

test("chat participants follow a merge once, lose access on removal and cascade with the team", async (t) => {
  const organizationId = await makeTestOrg();
  const users = await Promise.all([makeTestUser(), makeTestUser(), makeTestUser()]);
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers(users); });
  const [from, to, other] = await Promise.all(users.map(async userId => {
    await makeTestMember(organizationId, userId);
    return { userId, memberId: `m-${organizationId}-${userId}` };
  }));
  const [a, b] = await Promise.all([makeTestSession({ organizationId }), makeTestSession({ organizationId })]);
  const grant = { organizationId, addedByUserId: from.userId, memberId: from.memberId };
  await db.insert(chatParticipant).values([
    { ...grant, chatId: a.id }, { ...grant, chatId: b.id }, { ...grant, chatId: b.id, memberId: to.memberId },
    { ...grant, chatId: a.id, memberId: other.memberId },
  ]);
  const rows = () => db.select().from(chatParticipant).where(eq(chatParticipant.organizationId, organizationId));
  await transaction(tx => mergeMember(tx, { organizationId, from, to }));
  assert.deepEqual((await rows()).map(r => r.memberId).sort(), [other.memberId, to.memberId, to.memberId].sort());
  assert.ok((await rows()).every(r => r.addedByUserId === to.userId));
  await db.delete(member).where(eq(member.id, to.memberId));
  assert.deepEqual((await rows()).map(r => r.memberId), [other.memberId]);
  await dropTestUsers([to.userId]);
  assert.equal((await rows())[0].addedByUserId, null);
  await dropTestOrgs([organizationId]);
  assert.deepEqual(await rows(), []);
});

test("the Activity history follows a merge, whether or not the target is a member already", async (t) => {
  const organizationId = await makeTestOrg();
  const [from, joined, outside] = [await makeTestUser(), await makeTestUser(), await makeTestUser()];
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([from, joined, outside]); });
  for (const userId of [from, joined]) await makeTestMember(organizationId, userId);
  const memberOf = (userId: string) => ({ userId, memberId: `m-${organizationId}-${userId}` });
  await db.insert(activityItem).values({ id: "item-" + organizationId, organizationId, userId: from, kind: "approval", title: "Send?", channel: "teams", outcome: "approved", at: new Date() });
  const owner = async () => (await db.select().from(activityItem).where(eq(activityItem.organizationId, organizationId))).map(row => row.userId);
  await transaction(tx => mergeMember(tx, { organizationId, from: memberOf(from), to: memberOf(joined) }));
  assert.deepEqual(await owner(), [joined]);
  // The target takes over the membership itself.
  await transaction(tx => mergeMember(tx, { organizationId, from: memberOf(joined), to: { userId: outside } }));
  assert.deepEqual(await owner(), [outside]);
});

test("merging members moves personal MCP servers and custom APIs and renames colliding names within max length", async (t) => {
  const organizationId = await makeTestOrg();
  const [fromUser, toUser] = [await makeTestUser(), await makeTestUser()];
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([fromUser, toUser]); });
  for (const userId of [fromUser, toUser]) await makeTestMember(organizationId, userId);
  const from = { userId: fromUser, memberId: `m-${organizationId}-${fromUser}` };
  const to = { userId: toUser, memberId: `m-${organizationId}-${toUser}` };
  const longMcp = "M".repeat(40);
  const longApi = "A".repeat(60);

  await db.insert(mcpServer).values([
    { organizationId, ownerMemberId: to.memberId, createdByUserId: to.userId, name: "Linear", url: "https://to.example.com/mcp" },
    { organizationId, ownerMemberId: from.memberId, createdByUserId: from.userId, name: "Linear", url: "https://from.example.com/mcp" },
    { organizationId, ownerMemberId: to.memberId, createdByUserId: to.userId, name: longMcp, url: "https://to-long.example.com/mcp" },
    { organizationId, ownerMemberId: from.memberId, createdByUserId: from.userId, name: longMcp, url: "https://from-long.example.com/mcp" },
  ]);
  await db.insert(customApi).values([
    { organizationId, ownerMemberId: to.memberId, createdByUserId: to.userId, name: "Billing", slug: "billing_to_" + cuid().slice(-6), baseUrl: "https://to.example.com", allowedMethods: ["GET"], authType: "bearer", authMeta: {} },
    { organizationId, ownerMemberId: from.memberId, createdByUserId: from.userId, name: "billing", slug: "billing_from_" + cuid().slice(-6), baseUrl: "https://from.example.com", allowedMethods: ["GET"], authType: "bearer", authMeta: {} },
    { organizationId, ownerMemberId: to.memberId, createdByUserId: to.userId, name: longApi, slug: "long_to_" + cuid().slice(-6), baseUrl: "https://to-long.example.com", allowedMethods: ["GET"], authType: "bearer", authMeta: {} },
    { organizationId, ownerMemberId: from.memberId, createdByUserId: from.userId, name: longApi.toLowerCase(), slug: "long_from_" + cuid().slice(-6), baseUrl: "https://from-long.example.com", allowedMethods: ["GET"], authType: "bearer", authMeta: {} },
  ]);

  await transaction(tx => mergeMember(tx, { organizationId, from, to }));

  const movedMcp = await db.select({ ownerMemberId: mcpServer.ownerMemberId, name: mcpServer.name }).from(mcpServer).where(eq(mcpServer.organizationId, organizationId));
  assert.ok(movedMcp.every(r => r.ownerMemberId === to.memberId));
  assert.deepEqual(movedMcp.map(r => r.name).sort(), ["Linear", "Linear (2)", "M".repeat(36) + " (2)", longMcp].sort());
  assert.ok(movedMcp.every(r => Array.from(r.name).length <= 40));

  const movedApis = await db.select({ ownerMemberId: customApi.ownerMemberId, name: customApi.name }).from(customApi).where(eq(customApi.organizationId, organizationId));
  assert.ok(movedApis.every(r => r.ownerMemberId === to.memberId));
  assert.deepEqual(movedApis.map(r => r.name).sort(), [longApi, "Billing", "a".repeat(56) + " (2)", "billing (2)"].sort());
  assert.ok(movedApis.every(r => Array.from(r.name).length <= 60));
});
