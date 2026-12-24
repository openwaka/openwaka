import assert from "node:assert/strict";
import { after, test } from "node:test";

import cuid from "cuid";
import { sql } from "drizzle-orm";

import { db, transaction } from "./client";
import { copyMemberFiles, mergeMember } from "./member-merge";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryObjectStore, seedWebConversation, webConversation } from "./testing";

after(async () => { await db.$client.end(); });

test("every reference to a user or membership is merged or has a reason not to be", async () => {
  const rows = await db.execute<{ reference: string }>(sql`
    SELECT c.conrelid::regclass::text || '.' || a.attname AS reference
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'f' AND c.confrelid IN ('"user"'::regclass, 'member'::regclass)
  `, "objects");
  // mergeMember moves these.
  const merged = ["browser_sign_in.organizationId", "browser_sign_in.userId", "connection.connectedByUserId", "connection.ownerMemberId", "connection_member_access.grantedByUserId", "connection_member_access.memberId",
    "custom_api.createdByUserId", "doc.createdByUserId", "doc_member_access.grantedByUserId", "doc_member_access.memberId", "doc_version.createdByUserId", "doc_version_source.memberId", "event_handler.createdByUserId", "event_source.createdByUserId", "event_source.ownerMemberId",
    "mcp_server.createdByUserId", "member.userId", "message.createdByUserId", "reminder.createdByUserId", "reminder_occurrence.triggeredByUserId", "skill_submission.createdByUserId"];
  // A Teams-only account that never signed in has none of these: they need a session, an admin or a linked phone.
  const absent = ["account.userId", "session.userId", "invitation.inviterId", "proactive_routine_state.pausedByUserId", "connection_tool_policy.updatedByUserId", "custom_api_tool_policy.updatedByUserId", "slack_channel_policy.updated_by_user_id",
    "slack_connection.createdById", "teams_connection.createdById", "imessage_binding.memberId", "telegram_binding.memberId", "whatsapp_binding.memberId", "skill_submission.decidedByUserId"];
  assert.deepEqual(rows.map(row => row.reference.replaceAll('"', "")).sort(), [...merged, ...absent].sort(),
    "Move the new reference in mergeMember, or list it here as absent with the reason");
});

test("merging moves the conversations about jobs, and the target keeps its own about the same task", async () => {
  const orgId = await makeTestOrg();
  const [from, to] = [await makeTestUser(), await makeTestUser()].map(userId => ({ userId, memberId: `m-${orgId}-${userId}` }));
  const [moved, shared, own] = [cuid(), cuid(), cuid()];
  try {
    for (const { userId } of [from, to]) await makeTestMember(orgId, userId);
    for (const jobId of [moved, shared]) await seedWebConversation(orgId, from.memberId, jobId, "from Teams");
    for (const jobId of [shared, own]) await seedWebConversation(orgId, to.memberId, jobId, "from the web");
    const [incoming, kept] = [await webConversation(from.memberId, moved), await webConversation(to.memberId, shared)];
    await transaction(tx => mergeMember(tx, { organizationId: orgId, from, to }));
    assert.deepEqual(await webConversation(to.memberId, moved), incoming);
    assert.deepEqual([await webConversation(to.memberId, shared), await webConversation(to.memberId, own)], [kept, kept]);
    // The row with its charges and runs stays, as for any chat that both have.
    assert.deepEqual([await webConversation(from.memberId, moved), await webConversation(from.memberId, shared)], [[], ["chat"]]);
  } finally {
    await dropTestOrgs([orgId]);
    await dropTestUsers([from.userId, to.userId]);
  }
});

test("copying personal files keeps both versions, can be repeated and leaves later writes", async () => {
  const objects = new MemoryObjectStore();
  const put = (user: string, path: string, text: string) => objects.put(`org/member/${user}/${path}`, Buffer.from(text));
  await put("old", "same.txt", "same");
  await put("old", "notes.txt", "old notes");
  await put("new", "same.txt", "same");
  await put("new", "notes.txt", "new notes");
  await put("new", "from-teams/notes.txt", "earlier notes");
  await copyMemberFiles(objects, "org", "old", "new");
  const cleanUp = await copyMemberFiles(objects, "org", "old", "new");
  await put("old", "same.txt", "written meanwhile");
  await cleanUp();
  const files: Record<string, string> = {};
  for await (const { key } of objects.list("org/")) files[key.slice("org/member/".length)] = Buffer.from((await objects.get(key))!.bytes).toString();
  assert.deepEqual(files, {
    "new/same.txt": "same", "new/notes.txt": "new notes", "new/from-teams/notes.txt": "earlier notes",
    "new/from-teams/from-teams/notes.txt": "old notes", "old/same.txt": "written meanwhile",
  });
});
