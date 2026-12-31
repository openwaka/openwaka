import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import cuid from "cuid";
import { eq, sql } from "drizzle-orm";

import { CHARGE_ROW_ID_PREFIX, UNATTRIBUTED_CHARGE_CHANNEL, privateChatPrefix, webConversationThreadId, webThreadId } from "./chat";
import { db, transaction } from "./client";
import {
  cancelOrgReminders,
  collectMemberMemoryKeys,
  collectOrgMemoryKeys,
  deleteJobConversations,
  deleteObjectKeys,
  deleteOrganizationDatabaseRecords,
  deletePrefixObjects,
  deleteUserDatabaseRecords,
  DOC_OPENED_PREFIX,
  DOC_REQUEST_PREFIX,
  DOC_REQUEST_SENT_PREFIX,
  eveMemoryObjectKey,
  loadKeptMemberCleanupSnapshot,
  loadOrgDeletionSnapshot,
  GOAL_PLAN_PREFIX,
  GOAL_START_PREFIX,
  QUIET_TASK_PREFIX,
  RUN_NOTICE_PREFIX,
  SLACK_INVITATION_PREFIX,
  USAGE_ALERT_PREFIX,
  withDeletionLock,
  withSiteLock,
} from "./deletion";
import * as tables from "./schema";
import { starterClaimHashes } from "./starter-claim";
import { dropTestOrgs, dropTestUsers, makeTestOrg, MemoryBlobStore, behindTransactionPooler, seedWebConversation, webConversation } from "./testing";

async function seedUser(email: string, name: string): Promise<string> {
  const id = `u_${randomUUID()}`;
  await db.insert(tables.user).values({ id, name, email });
  return id;
}

async function seedMember(organizationId: string, userId: string, role: "admin" | "member"): Promise<string> {
  const id = `m_${randomUUID()}`;
  await db.insert(tables.member).values({ id, organizationId, userId, role });
  return id;
}

async function seedEmailState(orgId: string, userId: string, memberId: string) {
  const token = randomUUID();
  await db.insert(tables.chatStateCache).values([
    { keyPrefix: "openwaka:email-org", cacheKey: userId, value: orgId },
    { keyPrefix: "openwaka:email-approval", cacheKey: token, value: JSON.stringify({ memberId, orgId, userId }) },
  ]);
  return async () => {
    assert.equal(await db.$count(tables.chatStateCache, sql`cache_key IN (${userId}, ${token}) AND key_prefix IN ('openwaka:email-approval','openwaka:email-org')`), 0);
  };
}

async function seedWebState(memberId: string) {
  const threads = [webThreadId(memberId), webConversationThreadId(memberId, "goal-" + randomUUID())];
  const keys = threads.flatMap(thread => [`active:${thread}`, `receipt:${thread}:message`, `answered:card:${thread}`,
    `present:${thread}`, `goal-grants:id:owner:${thread}`, `uploads:file:${thread}`, `prompt:${thread}`, `question:${thread}`]);
  const receipt = "session:" + randomUUID(), offer = "goal-offer:" + randomUUID();
  keys.push("settled:" + receipt, offer);
  await db.insert(tables.chatStateCache).values(keys.map(cacheKey => ({ keyPrefix: "web", cacheKey,
    value: cacheKey === offer ? memberId : cacheKey.startsWith("receipt:") ? JSON.stringify(receipt) : "{}" })));
  const lists = threads.map(thread => "msg-history:" + thread);
  await db.insert(tables.chatStateLists).values(lists.map(listKey => ({ keyPrefix: "web", listKey, value: "{}" })));
  const requests = DOC_REQUEST_PREFIX + memberId;
  await db.insert(tables.chatStateCache).values({ keyPrefix: requests, cacheKey: randomUUID(), value: "open" });
  return async () => {
    assert.deepEqual(await db.query.chatStateCache.findMany({ where: { keyPrefix: "web", cacheKey: { in: keys } } }), []);
    assert.deepEqual(await db.query.chatStateLists.findMany({ where: { keyPrefix: "web", listKey: { in: lists } } }), []);
    assert.deepEqual(await db.query.chatStateCache.findMany({ where: { keyPrefix: requests } }), []);
  };
}

describe("packages/db deletion primitives", () => {
  it("deletes organization rows, org-exclusive Slack placeholder users, chat_state, storage prefixes, and Eve memory keys while preserving shared users", async () => {
    const orgA = await makeTestOrg();
    const orgB = await makeTestOrg();
    const adminUser = await seedUser(`admin-${randomUUID().slice(0, 8)}@example.test`, "Admin");
    const exclusiveSlackUser = await seedUser(`slack-t1-u1-${randomUUID().slice(0, 8)}@slack.invalid`, "Slack Exclusive");
    const sharedSlackUser = await seedUser(`slack-t1-u2-${randomUUID().slice(0, 8)}@slack.invalid`, "Slack Shared");
    const memberAdmin = await seedMember(orgA, adminUser, "admin");
    const memberSlackExclusive = await seedMember(orgA, exclusiveSlackUser, "member");
    await seedMember(orgA, sharedSlackUser, "member");
    const memberB = await seedMember(orgB, sharedSlackUser, "member");
    const job = cuid();

    const store = new MemoryBlobStore();
    const objects = store.objects();
    const putText = (key: string, text: string) => objects.put(key, Buffer.from(text), { contentType: "text/plain" });

    try {
      await db.insert(tables.chatStateCache).values([orgA, orgB].flatMap(org => [
        { keyPrefix: USAGE_ALERT_PREFIX, cacheKey: org + ":period:70", value: "1" },
        { keyPrefix: SLACK_INVITATION_PREFIX, cacheKey: org + ":TTEAM:UPERSON", value: "1" },
      ]));
      await db.insert(tables.workspaceUsageReport).values({ organizationId: orgA, status: "ready", reportMarkdown: "Summary" });
      await db.insert(tables.proactiveRoutineState).values([orgA, orgB].map(organizationId => ({ organizationId, kind: "heartbeat" as const })));
      await db.insert(tables.slackConnection).values({
        organizationId: orgA,
        slackTeamId: "T_DEL_1",
        slackTeamName: "Del Workspace",
        appId: "A_DEL_1",
        botUserId: "B_DEL_1",
        botTokenSealed: "sealed-token",
        createdById: adminUser,
      });
      for (const [org, member] of [[orgA, memberAdmin], [orgA, memberSlackExclusive], [orgB, memberB]] as const) await seedWebConversation(org, member, job);
      const jobInB = await webConversation(memberB, job);
      const [webChat] = await db.insert(tables.chat).values({
        organizationId: orgA,
        platform: "web",
        channelId: webThreadId(memberAdmin),
        chatType: "p2p",
        threadRootId: memberAdmin,
      }).returning();
      await db.insert(tables.chat).values({
        organizationId: orgA, platform: "teams", channelId: JSON.stringify(["tenant", "room"]),
        chatType: "group", threadRootId: "disconnected",
      });
      const [slackChat] = await db.insert(tables.chat).values({
        organizationId: orgA,
        platform: "slack",
        channelId: "C_CHAN_1:1700000000.000100",
        chatType: "group",
        threadRootId: memberAdmin,
      }).returning();
      const trigger = randomUUID(), refused = randomUUID();
      await db.insert(tables.message).values([
        { id: trigger, organizationId: orgA, chatId: slackChat!.id, role: "user", parts: [], turnId: trigger, createdByUserId: adminUser },
        { id: refused, organizationId: orgA, chatId: slackChat!.id, role: "assistant", status: "failed", turnId: trigger,
          parts: [{ type: "data-refused-result", data: { text: "Unsent" } }] },
      ]);
      const [rem] = await db.insert(tables.reminder).values({
        organizationId: orgA,
        createdByUserId: adminUser,
        title: "Org task",
        instruction: "Run check",
        kind: "once",
        localStart: new Date("2027-01-01T10:00:00Z"),
        timeZone: "UTC",
        visibility: "org",
        chatId: slackChat!.id,
        status: "active",
        nextRunAt: new Date("2027-01-01T10:00:00Z"),
      }).returning();
      await db.insert(tables.connection).values({
        organizationId: orgA,
        provider: "linear",
        accountLabel: "Team Linear",
        status: "active",
        connectedByUserId: adminUser,
        connectedAccountId: "ca_org_del_1",
        remoteProjectId: "proj_del_1",
        providerConfigId: "pc_del_1",
        remoteUserId: orgA,
      });
      const [sharedAccount] = await db.insert(tables.connection).values({
        organizationId: orgA, provider: "linear", accountLabel: "Shared Linear", remoteUserId: memberAdmin, ownerMemberId: memberAdmin,
      }).returning();
      await db.insert(tables.connectionMemberAccess).values({ connectionId: sharedAccount!.id, organizationId: orgA, memberId: memberSlackExclusive });
      const checkWeb = await seedWebState(memberAdmin);
      await db.insert(tables.chatStateCache).values({ keyPrefix: privateChatPrefix(memberAdmin), cacheKey: "telegram:session", value: "{}" });
      const quiet = [];
      for (const [organizationId, userId] of [[orgA, adminUser], [orgB, sharedSlackUser]] as const) {
        const [task] = await db.insert(tables.reminder).values({
          organizationId, createdByUserId: userId, title: "Digest", instruction: "Report", timeZone: "UTC", visibility: "org",
          kind: "weekly", minuteOfDay: 540, weekdays: [1, 2], status: "active", nextRunAt: new Date(),
        }).returning({ id: tables.reminder.id });
        const doc = randomUUID();
        const told = task!.id + ":archived";
        await db.insert(tables.doc).values({ id: doc, organizationId, createdByUserId: userId, title: "Report" });
        await db.insert(tables.chatStateCache).values([[QUIET_TASK_PREFIX, task!.id], [GOAL_PLAN_PREFIX, task!.id], [GOAL_START_PREFIX, task!.id], [DOC_OPENED_PREFIX, doc], [RUN_NOTICE_PREFIX, told]].map(([keyPrefix, cacheKey]) => ({ keyPrefix: keyPrefix!, cacheKey: cacheKey!, value: "" })));
        quiet.push(task!.id, doc, told);
      }

      // Seed org files, keep-org files, and Eve memory objects across all 4 slots.
      await putText(`${orgA}/team/workspace/report.txt`, "org file");
      await putText(`${orgA}/member/${adminUser}/notes.txt`, "member file");
      await putText(`${orgB}/team/workspace/keep.txt`, "keep me");

      const orgMemKey = eveMemoryObjectKey("organization", [orgA]);
      const personalMemKey = eveMemoryObjectKey("personal", [orgA, memberAdmin]);
      const teamsMemKey = eveMemoryObjectKey("channel", [orgA, "teams", "tenant", "room"]);
      const channelMemKey = eveMemoryObjectKey("channel", [orgA, "slack", "T_DEL_1", "C_CHAN_1"]);
      const taskMemKey = eveMemoryObjectKey("task", [orgA, rem!.id, "org", "slack", "public", slackChat!.id]);
      const keepOrgMemKey = eveMemoryObjectKey("organization", [orgB]);
      for (const k of [orgMemKey, personalMemKey, channelMemKey, teamsMemKey, taskMemKey, keepOrgMemKey]) {
        await putText(k, "memory");
      }

      const snapshot = await loadOrgDeletionSnapshot(orgA);
      assert.ok(snapshot);
      assert.equal(snapshot.id, orgA);
      assert.ok(snapshot.slackPlaceholderUserIds.includes(exclusiveSlackUser));
      assert.ok(snapshot.slackPlaceholderUserIds.includes(sharedSlackUser));

      await cancelOrgReminders(orgA);
      const cancelledRem = await db.query.reminder.findFirst({ where: { id: rem!.id } });
      assert.equal(cancelledRem?.status, "cancelled");
      assert.equal(cancelledRem?.nextRunAt, null);

      await deletePrefixObjects(objects, `${orgA}/`);
      const memKeys = collectOrgMemoryKeys({
        orgId: orgA,
        memberIds: snapshot.members.map((m) => m.id),
        slackTeamIds: snapshot.slackTeamIds,
        slackChannelIds: snapshot.slackCacheChannelIds,
        reminders: snapshot.reminders,
        chats: snapshot.chats,
      });
      await deleteObjectKeys(objects, memKeys);

      const checkEmail = await seedEmailState(orgA, adminUser, memberAdmin);
      const checkFormer = await seedEmailState(orgA, randomUUID(), randomUUID());
      await db.insert(tables.chatStateCache).values({ keyPrefix: "openwaka:email-org", cacheKey: sharedSlackUser, value: orgB });
      const res = await deleteOrganizationDatabaseRecords(orgA, {
        memberIds: snapshot.members.map((m) => m.id),
        waUserIds: snapshot.waUserIds,
        slackPlaceholderUserIds: snapshot.slackPlaceholderUserIds,
      });
      assert.equal(res.deleted, true);
      await checkEmail();
      await checkFormer();
      const [kept] = await db.delete(tables.chatStateCache).where(sql`key_prefix = 'openwaka:email-org' AND cache_key = ${sharedSlackUser}`).returning();
      assert.equal(kept?.value, orgB);

      assert.equal(await db.$count(tables.message, eq(tables.message.id, refused)), 0);
      await checkWeb();
      // Verify DB cleanup
      assert.equal(await db.$count(tables.organization, eq(tables.organization.id, orgA)), 0);
      assert.equal(await db.$count(tables.workspaceUsageReport, eq(tables.workspaceUsageReport.organizationId, orgA)), 0);
      const routines = await db.query.proactiveRoutineState.findMany({ where: { organizationId: { in: [orgA, orgB] } }, columns: { organizationId: true } });
      assert.deepEqual(routines, [{ organizationId: orgB }]);
      const sent = await db.query.chatStateCache.findMany({
        where: { keyPrefix: USAGE_ALERT_PREFIX }, columns: { cacheKey: true },
      });
      assert.deepEqual(sent, [{ cacheKey: orgB + ":period:70" }]);
      assert.deepEqual(await db.query.chatStateCache.findMany({
        where: { keyPrefix: SLACK_INVITATION_PREFIX }, columns: { cacheKey: true },
      }), [{ cacheKey: orgB + ":TTEAM:UPERSON" }]);
      const left = await db.query.chatStateCache.findMany({ where: { cacheKey: { in: quiet } }, columns: { cacheKey: true } });
      assert.deepEqual(new Set(left.map(row => row.cacheKey)), new Set(quiet.slice(3)));
      assert.equal(await db.$count(tables.chat, eq(tables.chat.id, webChat!.id)), 0);
      assert.equal(await db.$count(tables.user, eq(tables.user.id, exclusiveSlackUser)), 0);
      assert.equal(await db.$count(tables.user, eq(tables.user.id, sharedSlackUser)), 1);
      assert.equal(await db.$count(tables.user, eq(tables.user.id, adminUser)), 1);
      assert.equal(await db.$count(tables.member, eq(tables.member.id, memberSlackExclusive)), 0);

      assert.equal(await db.$count(tables.connectionMemberAccess, eq(tables.connectionMemberAccess.organizationId, orgA)), 0);

      // Verify OOMOL revocation trigger enqueued the deleted org connection
      const rev = await db.query.connectorRevocation.findFirst({ where: { connectedAccountId: "ca_org_del_1" } });
      assert.ok(rev);
      await db.delete(tables.connectorRevocation).where(eq(tables.connectorRevocation.id, rev.id));

      // Verify web chat_state cleared
      const remainingCache = await db.execute<{ c: bigint }>(sql`
        SELECT count(*)::bigint AS c FROM chat_state_cache
        WHERE (key_prefix = 'web' AND cache_key = ${`active:${webThreadId(memberAdmin)}`}) OR key_prefix = ${privateChatPrefix(memberAdmin)}
      `, "objects");
      assert.equal(remainingCache[0]?.c, 0n);
      assert.deepEqual([await webConversation(memberAdmin, job), await webConversation(memberSlackExclusive, job)], [[], []]);
      assert.ok(jobInB.length);
      assert.deepEqual(await webConversation(memberB, job), jobInB);

      // Verify storage & memory objects cleared for orgA, untouched for orgB
      assert.equal(await objects.head(`${orgA}/team/workspace/report.txt`), null);
      assert.equal(await objects.head(`${orgA}/member/${adminUser}/notes.txt`), null);
      assert.ok(await objects.head(`${orgB}/team/workspace/keep.txt`));
      assert.equal(await objects.head(orgMemKey), null);
      assert.equal(await objects.head(personalMemKey), null);
      assert.equal(await objects.head(channelMemKey), null);
      assert.equal(await objects.head(teamsMemKey), null);
      assert.equal(await objects.head(taskMemKey), null);
      assert.ok(await objects.head(keepOrgMemKey));
    } finally {
      await dropTestOrgs([orgA, orgB]);
      await dropTestUsers([adminUser, exclusiveSlackUser, sharedSlackUser]);
    }
  });

  it("deletes a regular member's private chats, reminders, files, personal memory, and temp auth rows while preserving team assets", async () => {
    const orgId = await makeTestOrg();
    const adminUser = await seedUser(`owner-${randomUUID().slice(0, 8)}@example.test`, "Owner");
    const memberEmail = `member-${randomUUID().slice(0, 8)}@example.test`;
    const memberUser = await seedUser(memberEmail, "Member");
    const adminMemberId = await seedMember(orgId, adminUser, "admin");
    const regularMemberId = await seedMember(orgId, memberUser, "member");

    const store = new MemoryBlobStore();
    const objects = store.objects();
    const putText = (key: string, text: string) => objects.put(key, Buffer.from(text), { contentType: "text/plain" });

    try {
      const job = cuid();
      for (const member of [regularMemberId, adminMemberId]) await seedWebConversation(orgId, member, job);
      const adminsJob = await webConversation(adminMemberId, job);
      const [p2pChat] = await db.insert(tables.chat).values({
        organizationId: orgId,
        platform: "web",
        channelId: webThreadId(regularMemberId),
        chatType: "p2p",
        threadRootId: regularMemberId,
      }).returning();
      const [groupChat] = await db.insert(tables.chat).values({
        organizationId: orgId,
        platform: "slack",
        channelId: "C_TEAM:1700000000.000200",
        chatType: "group",
        threadRootId: adminMemberId,
      }).returning();
      const groupMsgId = randomUUID();
      await db.insert(tables.message).values({
        id: groupMsgId,
        organizationId: orgId,
        chatId: groupChat!.id,
        role: "user",
        parts: [{ type: "text", text: "hello team" }],
        turnId: groupMsgId,
        createdByUserId: memberUser,
      });
      const refused = randomUUID();
      await db.insert(tables.message).values({
        id: refused, organizationId: orgId, chatId: groupChat!.id, role: "assistant", status: "failed", turnId: groupMsgId,
        parts: [{ type: "data-refused-result", data: { text: "Never shared" } }],
      });
      const privateMsgId = randomUUID();
      const chargeAnchorId = `${CHARGE_ROW_ID_PREFIX}anchor-${randomUUID()}`;
      const chargeRowId = `${CHARGE_ROW_ID_PREFIX}charge-${randomUUID()}`;
      await db.insert(tables.message).values([
        { id: privateMsgId, organizationId: orgId, chatId: p2pChat!.id, role: "user", parts: [{ type: "text", text: "private question" }], turnId: privateMsgId, createdByUserId: memberUser },
        { id: chargeAnchorId, organizationId: orgId, chatId: p2pChat!.id, role: "user", parts: [], turnId: chargeAnchorId, createdByUserId: memberUser },
      ]);
      await db.insert(tables.message).values({
        id: chargeRowId, organizationId: orgId, chatId: p2pChat!.id, role: "assistant", status: "done", parts: [], turnId: chargeAnchorId, costMicrosUsd: 1234, finishedAt: new Date(),
      });
      const [personalRem] = await db.insert(tables.reminder).values({
        organizationId: orgId,
        createdByUserId: memberUser,
        title: "Personal reminder",
        instruction: "Ping me",
        kind: "once",
        localStart: new Date("2027-01-01T10:00:00Z"),
        timeZone: "UTC",
        visibility: "personal",
        chatId: p2pChat!.id,
      }).returning();
      const plan = { keyPrefix: GOAL_PLAN_PREFIX, cacheKey: personalRem!.id };
      const begun = { keyPrefix: GOAL_START_PREFIX, cacheKey: personalRem!.id };
      await db.insert(tables.chatStateCache).values([{ ...plan, value: '["Call the customer"]' }, { ...begun, value: '{"turns":[],"earlier":[]}' }]);
      const [teamRem] = await db.insert(tables.reminder).values({
        organizationId: orgId,
        createdByUserId: memberUser,
        title: "Shared team reminder",
        instruction: "Team standup",
        kind: "once",
        localStart: new Date("2027-01-01T10:00:00Z"),
        timeZone: "UTC",
        visibility: "org",
        chatId: groupChat!.id,
      }).returning();
      const connections = await db.insert(tables.connection).values([
        {
          organizationId: orgId,
          provider: "linear",
          accountLabel: "Member Personal",
          status: "active",
          connectedByUserId: memberUser,
          ownerMemberId: regularMemberId,
          connectedAccountId: "ca_member_personal",
          remoteProjectId: "proj_1",
          providerConfigId: "pc_1",
          remoteUserId: regularMemberId,
        },
        {
          organizationId: orgId,
          provider: "linear",
          accountLabel: "Team Shared",
          status: "active",
          connectedByUserId: memberUser,
          ownerMemberId: null,
          connectedAccountId: "ca_team_shared",
          remoteProjectId: "proj_1",
          providerConfigId: "pc_1",
          remoteUserId: orgId,
        },
        { organizationId: orgId, provider: "linear", accountLabel: "Admin Shared", remoteUserId: adminMemberId, ownerMemberId: adminMemberId },
      ]).returning();
      // Each person shares an account with the other.
      const [memberAccount, , adminAccount] = connections;
      await db.insert(tables.serviceToolPolicy).values({
        organizationId: orgId, source: "ads", targetId: "example", actionId: "report", mode: "ask", updatedByUserId: memberUser,
      });
      await db.insert(tables.connectionMemberAccess).values([
        { connectionId: memberAccount!.id, organizationId: orgId, memberId: adminMemberId, grantedByUserId: memberUser },
        { connectionId: adminAccount!.id, organizationId: orgId, memberId: regularMemberId, grantedByUserId: adminUser },
      ]);
      await db.insert(tables.serviceToolPolicy).values(connections.slice(0, 2).map(({ id }) => ({
        organizationId: orgId, source: "connector" as const, targetId: id, actionId: "linear.list_issues", mode: "ask" as const, updatedByUserId: memberUser,
      })));
      await db.insert(tables.proactiveRoutineState).values({
        organizationId: orgId, kind: "heartbeat", status: "paused", pauseReason: "manual", pausedAt: new Date(), pausedByUserId: memberUser,
      });
      const pendingInviteId = randomUUID();
      await db.insert(tables.invitation).values({
        id: pendingInviteId,
        organizationId: orgId,
        email: memberEmail.toUpperCase(),
        role: "admin",
        status: "pending",
        expiresAt: new Date(Date.now() + 86_400_000),
        inviterId: adminUser,
      });
      await db.insert(tables.verification).values({
        id: randomUUID(),
        identifier: `sign-in-otp-${memberEmail}`,
        value: "hashed",
        expiresAt: new Date(Date.now() + 60_000),
      });

      const personalFile = `${orgId}/member/${memberUser}/private.txt`;
      const teamFile = `${orgId}/team/workspace/shared.txt`;
      const personalMem = eveMemoryObjectKey("personal", [orgId, regularMemberId]);
      const personalTaskMem = eveMemoryObjectKey("task", [orgId, personalRem!.id, "personal", "web", "direct", p2pChat!.id]);
      const orgMem = eveMemoryObjectKey("organization", [orgId]);
      for (const k of [personalFile, teamFile, personalMem, personalTaskMem, orgMem]) {
        await putText(k, "data");
      }

      const checkWeb = await seedWebState(regularMemberId);
      const sentPrefix = DOC_REQUEST_SENT_PREFIX + memberUser;
      const adminSentPrefix = DOC_REQUEST_SENT_PREFIX + adminUser;
      await db.insert(tables.chatStateCache).values([
        { keyPrefix: sentPrefix, cacheKey: randomUUID(), value: JSON.stringify({ requestedAt: new Date().toISOString() }) },
        { keyPrefix: adminSentPrefix, cacheKey: randomUUID(), value: JSON.stringify({ requestedAt: new Date().toISOString() }) },
      ]);
      const snap = await loadKeptMemberCleanupSnapshot(orgId, regularMemberId, memberUser);
      await deletePrefixObjects(objects, `${orgId}/member/${memberUser}/`);
      await deleteObjectKeys(objects, collectMemberMemoryKeys({
        orgId,
        memberIds: snap.memberIds,
        personalReminders: snap.personalReminders,
        chats: snap.chats,
      }));
      const tenant = randomUUID(), oid = randomUUID();
      const directory = createHash("sha256").update(JSON.stringify([tenant, oid])).digest("hex") + "@teams.invalid";
      await db.insert(tables.teamsConnection).values({ organizationId: orgId, teamsTenantId: tenant });
      await db.insert(tables.account).values({ id: randomUUID(), userId: memberUser, providerId: "microsoft", accountId: tenant + ":" + oid });
      const checkEmail = await seedEmailState(orgId, memberUser, regularMemberId);
      const res = await deleteUserDatabaseRecords({
        userId: memberUser,
        email: memberEmail,
        keptMemberships: [snap],
        waUserIds: [],
      });
      assert.equal(res.deleted, true);

      await checkEmail();
      assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, sentPrefix)), 0);
      assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, adminSentPrefix)), 1);
      await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, adminSentPrefix));

      assert.ok(await db.query.slackAutoJoinBlock.findFirst({ where: { organizationId: orgId, email: directory } }));
      assert.ok(await db.query.slackAutoJoinBlock.findFirst({ where: { organizationId: orgId, email: memberEmail.toLowerCase() } }));

      await checkWeb();
      // The member's own account and both grants are gone. The account shared with them stays with its owner.
      assert.equal(await db.$count(tables.connection, eq(tables.connection.id, memberAccount!.id)), 0);
      assert.equal(await db.$count(tables.connectionMemberAccess, eq(tables.connectionMemberAccess.organizationId, orgId)), 0);
      assert.equal(await db.$count(tables.connection, eq(tables.connection.id, adminAccount!.id)), 1);

      // Member's private data is gone
      assert.equal(await db.$count(tables.user, eq(tables.user.id, memberUser)), 0);
      assert.deepEqual([await webConversation(regularMemberId), await webConversation(regularMemberId, job)], [[], []]);
      assert.deepEqual(await webConversation(adminMemberId, job), adminsJob);
      assert.equal(await db.$count(tables.chat, eq(tables.chat.id, p2pChat!.id)), 0);
      assert.equal(await db.$count(tables.reminder, eq(tables.reminder.id, personalRem!.id)), 0);
      for (const where of [plan, begun]) assert.equal(await db.query.chatStateCache.findFirst({ where }), undefined);
      assert.equal(await db.$count(tables.verification, eq(tables.verification.identifier, `sign-in-otp-${memberEmail}`)), 0);
      const invAfterDelete = await db.query.invitation.findFirst({ where: { id: pendingInviteId } });
      assert.equal(invAfterDelete?.status, "canceled");
      assert.equal(await objects.head(personalFile), null);
      assert.equal(await objects.head(personalMem), null);
      assert.equal(await objects.head(personalTaskMem), null);

      // Private conversation content is gone, but its content-free charge rows move to the team's unattributed charge chat
      assert.equal(await db.$count(tables.message, eq(tables.message.id, privateMsgId)), 0);
      const unattributed = await db.query.chat.findFirst({ where: { organizationId: orgId, platform: "web", channelId: UNATTRIBUTED_CHARGE_CHANNEL, threadRootId: "" } });
      assert.ok(unattributed);
      const keptAnchor = await db.query.message.findFirst({ where: { id: chargeAnchorId } });
      const keptCharge = await db.query.message.findFirst({ where: { id: chargeRowId } });
      assert.equal(keptAnchor?.chatId, unattributed.id);
      assert.equal(keptAnchor?.createdByUserId, null);
      assert.deepEqual(keptAnchor?.parts, []);
      assert.equal(keptCharge?.chatId, unattributed.id);
      assert.equal(keptCharge?.costMicrosUsd, 1234);
      assert.deepEqual(keptCharge?.parts, []);

      // Personal OOMOL connection enqueued for revocation, team connection preserved
      const rev = await db.query.connectorRevocation.findFirst({ where: { connectedAccountId: "ca_member_personal" } });
      assert.ok(rev);
      await db.delete(tables.connectorRevocation).where(eq(tables.connectorRevocation.id, rev.id));
      const teamConn = await db.query.connection.findFirst({ where: { connectedAccountId: "ca_team_shared" } });
      assert.ok(teamConn);
      assert.equal(teamConn.connectedByUserId, null);
      const policy = await db.query.serviceToolPolicy.findFirst({ where: { organizationId: orgId, source: "ads" } });
      assert.equal(policy?.updatedByUserId, null);
      assert.equal(policy?.mode, "ask");
      const retained = await db.query.serviceToolPolicy.findMany({ where: { organizationId: orgId, source: "connector" } });
      assert.deepEqual(retained.map(row => [row.targetId, row.updatedByUserId]), [[teamConn.id, null]]);

      // Shared team chat, message (anonymized), team reminder (anonymized), team files & org memory preserved
      const keptMsg = await db.query.message.findFirst({ where: { id: groupMsgId } });
      assert.ok(keptMsg);
      assert.equal(keptMsg.createdByUserId, null);
      assert.deepEqual((await db.query.message.findFirst({ where: { id: refused } }))?.parts, []);
      const keptTeamRem = await db.query.reminder.findFirst({ where: { id: teamRem!.id } });
      assert.ok(keptTeamRem);
      assert.equal(keptTeamRem.createdByUserId, null);
      // A pause by the deleted admin stays: it belongs to the team.
      const routine = await db.query.proactiveRoutineState.findFirst({ where: { organizationId: orgId } });
      assert.deepEqual([routine?.status, routine?.pauseReason, routine?.pausedByUserId], ["paused", "manual", null]);
      assert.ok(await objects.head(teamFile));
      assert.ok(await objects.head(orgMem));
    } finally {
      await dropTestOrgs([orgId]);
      await dropTestUsers([adminUser, memberUser]);
    }
  });

  it("deletes the conversation about one job or about all, never a goal's, and keeps their charges and tasks in the member's own chat", async () => {
    const orgId = await makeTestOrg();
    const [user, other] = [await seedUser(`${randomUUID()}@example.test`, "Member"), await seedUser(`${randomUUID()}@example.test`, "Other")];
    const [member, colleague] = [await seedMember(orgId, user, "member"), await seedMember(orgId, other, "member")];
    const [job, second, goal] = [cuid(), cuid(), "goal-" + randomUUID()];
    try {
      const chat = await seedWebConversation(orgId, member, job);
      for (const id of [undefined, second, goal]) await seedWebConversation(orgId, member, id);
      for (const id of [undefined, job]) await seedWebConversation(orgId, colleague, id);
      const anchor = CHARGE_ROW_ID_PREFIX + randomUUID();
      await db.insert(tables.message).values({ id: anchor, turnId: anchor, organizationId: orgId, chatId: chat.id, role: "user", parts: [], createdByUserId: user });
      const [task] = await db.insert(tables.reminder).values({
        organizationId: orgId, createdByUserId: user, chatId: chat.id, title: "Stock", instruction: "Check stock", kind: "once", localStart: new Date(), timeZone: "UTC", visibility: "personal",
      }).returning();
      const all = async () => ({ own: await webConversation(member), goal: await webConversation(member, goal), second: await webConversation(member, second), colleague: [await webConversation(colleague), await webConversation(colleague, job)] });
      const before = await all();

      await transaction((tx) => deleteJobConversations(tx, orgId, member, job));
      assert.deepEqual(await webConversation(member, job), []);
      assert.deepEqual(await all(), before);
      const own = await db.query.chat.findFirst({ where: { channelId: webThreadId(member) } });
      assert.equal((await db.query.message.findFirst({ where: { id: anchor } }))?.chatId, own!.id);
      assert.equal((await db.query.reminder.findFirst({ where: { id: task!.id } }))?.chatId, own!.id);

      await transaction((tx) => deleteJobConversations(tx, orgId, member));
      assert.deepEqual(await all(), { ...before, second: [] });
    } finally {
      await dropTestOrgs([orgId]);
      await dropTestUsers([user, other]);
    }
  });

  it("releases deletion locks behind a transaction pooler", async (t) => {
    const heldLocks = await behindTransactionPooler(t);
    const key = `waka:delete-org:${randomUUID()}`;
    for (const run of [1, 2, 3]) {
      assert.deepEqual(await withDeletionLock(key, async () => run), { acquired: true, value: run });
    }
    await assert.rejects(withDeletionLock(key, async () => { throw new Error("cleanup failed"); }), /cleanup failed/);
    assert.equal(await heldLocks(), 0);
  });

  it("serializes concurrent deletions with withDeletionLock", async () => {
    const key = `test:delete-lock:${randomUUID()}`;
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      void withDeletionLock(key, async () => {
        resolve();
        await new Promise<void>((done) => { releaseFirst = done; });
        return "first";
      });
    });
    await firstEntered;
    const second = await withDeletionLock(key, async () => "second");
    assert.equal(second.acquired, false);
    releaseFirst();
    // Wait briefly for unlock
    await new Promise((r) => setTimeout(r, 50));
    const third = await withDeletionLock(key, async () => "third");
    assert.deepEqual(third, { acquired: true, value: "third" });
  });

  it("allows different Sites in the same team to lock concurrently while remaining mutually exclusive with org deletion and same-Site updates", async () => {
    const orgId = randomUUID();
    const docA = randomUUID();
    const docB = randomUUID();
    let releaseA!: () => void;
    const enteredA = new Promise<void>((resolve) => {
      void withSiteLock(orgId, docA, async () => {
        resolve();
        await new Promise<void>((done) => { releaseA = done; });
        return "site-a";
      });
    });
    await enteredA;

    // Different Site in the same team acquires concurrently.
    const siteB = await withSiteLock(orgId, docB, async () => "site-b");
    assert.deepEqual(siteB, { acquired: true, value: "site-b" });

    // Same Site is blocked.
    const sameSite = await withSiteLock(orgId, docA, async () => "site-a-2");
    assert.equal(sameSite.acquired, false);

    // Org deletion is blocked while a Site holds the shared org lock.
    const orgDelete = await withDeletionLock(`waka:delete-org:${orgId}`, async () => "deleted");
    assert.equal(orgDelete.acquired, false);

    releaseA();
    await new Promise((r) => setTimeout(r, 50));

    // While org deletion holds the exclusive lock, Site locks are blocked.
    let releaseDel!: () => void;
    const enteredDel = new Promise<void>((resolve) => {
      void withDeletionLock(`waka:delete-org:${orgId}`, async () => {
        resolve();
        await new Promise<void>((done) => { releaseDel = done; });
        return "deleted";
      });
    });
    await enteredDel;
    const blockedSite = await withSiteLock(orgId, docA, async () => "blocked");
    assert.equal(blockedSite.acquired, false);
    releaseDel();
    await new Promise((r) => setTimeout(r, 50));

    // Saturating both Site lock slots with nested transactions still leaves pool connections for ordinary queries.
    const releases: (() => void)[] = [];
    const entered = [randomUUID(), randomUUID()].map(id => new Promise<void>(resolve => {
      void withSiteLock(orgId, id, () => transaction(async () => {
        resolve();
        await new Promise<void>(done => { releases.push(done); });
      }));
    }));
    await Promise.all(entered);
    try {
      const { rows } = await db.execute<{ ok: number }>(sql`SELECT 1 AS ok`);
      assert.equal(rows[0]?.ok, 1);
    } finally {
      for (const release of releases) release();
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  it("backfills starter_credit_claim digests on deletion for historical granted users and cleans credit-turn-hold locks on org deletion", async () => {
    const orgA = await makeTestOrg();
    const orgB = await makeTestOrg();
    const grantedUserId = `u_${randomUUID()}`;
    const ungrantedUserId = `u_${randomUUID()}`;
    const placeholderUserId = `u_${randomUUID()}`;
    const grantedEmail = `historical-${randomUUID().slice(0, 8)}@example.test`;
    const oauthSub = `google-sub-${randomUUID()}`;
    const placeholderEmail = `slack-${randomUUID().slice(0, 8)}@slack.invalid`;

    const expectedHashes = starterClaimHashes({
      email: grantedEmail,
      emailVerified: true,
      accounts: [{ providerId: "google", accountId: oauthSub }],
    }).primaryHashes;

    try {
      await db.insert(tables.user).values([
        { id: grantedUserId, name: "Historical Granted", email: grantedEmail, emailVerified: true, starterCreditsGrantedAt: new Date() },
        { id: ungrantedUserId, name: "Never Granted", email: `ungranted-${randomUUID().slice(0, 8)}@example.test`, emailVerified: true },
        { id: placeholderUserId, name: "Placeholder", email: placeholderEmail, emailVerified: true, starterCreditsGrantedAt: new Date() },
      ]);
      await db.insert(tables.account).values([
        { id: randomUUID(), userId: grantedUserId, providerId: "google", accountId: oauthSub },
        { id: randomUUID(), userId: grantedUserId, providerId: "credential", accountId: grantedUserId },
      ]);
      await db.insert(tables.chatStateLocks).values([
        { keyPrefix: "credit-turn-hold", threadId: orgA, token: "tok-a", expiresAt: new Date(Date.now() + 60_000) },
        { keyPrefix: "credit-turn-hold", threadId: orgB, token: "tok-b", expiresAt: new Date(Date.now() + 60_000) },
      ]);

      await deleteUserDatabaseRecords({ userId: grantedUserId, email: grantedEmail, keptMemberships: [], waUserIds: [] });
      await deleteUserDatabaseRecords({ userId: ungrantedUserId, email: "unused@example.test", keptMemberships: [], waUserIds: [] });
      await deleteUserDatabaseRecords({ userId: placeholderUserId, email: placeholderEmail, keptMemberships: [], waUserIds: [] });

      assert.equal(expectedHashes.length, 2);
      for (const h of expectedHashes) {
        const row = await db.query.starterCreditClaim.findFirst({ where: { identityHash: h } });
        assert.ok(row, "expected historical granted user digest to be persisted");
        assert.notEqual(row.identityHash, grantedEmail);
        assert.notEqual(row.identityHash, oauthSub);
      }

      const draftPrefix = "openwaka:teams-draft:" + orgA;
      await db.insert(tables.chatStateCache).values({ keyPrefix: draftPrefix, cacheKey: "preview", value: "sealed" });
      const uploadPrefix = "openwaka:teams-upload:" + orgA;
      await db.insert(tables.chatStateCache).values({ keyPrefix: uploadPrefix, cacheKey: "card", value: "request" });
      const noticePrefix = "openwaka:teams-notice:" + orgA;
      await db.insert(tables.chatStateCache).values({ keyPrefix: noticePrefix, cacheKey: "room", value: "installation" });
      const submissions = [orgA, orgB].map(organizationId => ({ id: randomUUID(), organizationId, name: "weekly-report", description: "Weekly.", channel: "web" as const }));
      await db.insert(tables.skillSubmission).values(submissions);
      const cardPrefixes = submissions.map(({ id }) => "openwaka:skill-card:" + id);
      await db.insert(tables.chatStateCache).values(cardPrefixes.map(keyPrefix => ({ keyPrefix, cacheKey: "slack:admin", value: "sealed" })));
      const colleague = await seedUser(`colleague-${randomUUID()}@example.test`, "Colleague"), lastUsed = new Date("2026-01-02T03:04:05Z");
      await db.insert(tables.session).values({ id: randomUUID(), token: randomUUID(), userId: colleague, activeOrganizationId: orgA, updatedAt: lastUsed, expiresAt: new Date(Date.now() + 60_000) });
      const orgRes = await deleteOrganizationDatabaseRecords(orgA, {
        memberIds: [],
        waUserIds: [],
        slackPlaceholderUserIds: [],
      });
      assert.equal(orgRes.deleted, true);
      const kept = await db.query.session.findFirst({ where: { userId: colleague }, columns: { activeOrganizationId: true, updatedAt: true } });
      assert.deepEqual(kept, { activeOrganizationId: null, updatedAt: lastUsed }, "a deleted team is no use of a colleague's device");
      await dropTestUsers([colleague]);
      assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, noticePrefix)), 0);
      assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, uploadPrefix)), 0);
      assert.equal(await db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, draftPrefix)), 0);
      assert.deepEqual(await Promise.all(cardPrefixes.map(keyPrefix => db.$count(tables.chatStateCache, eq(tables.chatStateCache.keyPrefix, keyPrefix)))), [0, 1]);
      await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, cardPrefixes[1]!));
      const lockA = await db.query.chatStateLocks.findFirst({ where: { keyPrefix: "credit-turn-hold", threadId: orgA } });
      const lockB = await db.query.chatStateLocks.findFirst({ where: { keyPrefix: "credit-turn-hold", threadId: orgB } });
      assert.equal(lockA, undefined);
      assert.ok(lockB);
    } finally {
      for (const h of expectedHashes) {
        await db.delete(tables.starterCreditClaim).where(eq(tables.starterCreditClaim.identityHash, h));
      }
      await db.execute(sql`DELETE FROM chat_state_locks WHERE key_prefix = 'credit-turn-hold' AND thread_id IN (${orgA}, ${orgB})`);
      await dropTestOrgs([orgA, orgB]);
      await dropTestUsers([grantedUserId, ungrantedUserId, placeholderUserId]);
    }
  });
});
