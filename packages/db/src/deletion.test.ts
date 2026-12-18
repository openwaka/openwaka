import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { eq, sql } from "drizzle-orm";

import { CHARGE_ROW_ID_PREFIX, UNATTRIBUTED_CHARGE_CHANNEL, webThreadId } from "./chat";
import { db } from "./client";
import {
  cancelOrgReminders,
  collectMemberMemoryKeys,
  collectOrgMemoryKeys,
  deleteObjectKeys,
  deleteOrganizationDatabaseRecords,
  deletePrefixObjects,
  deleteUserDatabaseRecords,
  eveMemoryObjectKey,
  loadKeptMemberCleanupSnapshot,
  loadOrgDeletionSnapshot,
  withDeletionLock,
} from "./deletion";
import * as tables from "./schema";
import { starterClaimHashes } from "./starter-claim";
import { dropTestOrgs, dropTestUsers, makeTestOrg, MemoryBlobStore } from "./testing";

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
    await seedMember(orgB, sharedSlackUser, "member");

    const store = new MemoryBlobStore();
    const objects = store.objects();
    const putText = (key: string, text: string) => objects.put(key, Buffer.from(text), { contentType: "text/plain" });

    try {
      await db.insert(tables.slackConnection).values({
        organizationId: orgA,
        slackTeamId: "T_DEL_1",
        slackTeamName: "Del Workspace",
        appId: "A_DEL_1",
        botUserId: "B_DEL_1",
        botTokenSealed: "sealed-token",
        createdById: adminUser,
      });
      const [webChat] = await db.insert(tables.chat).values({
        organizationId: orgA,
        platform: "web",
        channelId: webThreadId(memberAdmin),
        chatType: "p2p",
        threadRootId: memberAdmin,
      }).returning();
      const [slackChat] = await db.insert(tables.chat).values({
        organizationId: orgA,
        platform: "slack",
        channelId: "C_CHAN_1:1700000000.000100",
        chatType: "group",
        threadRootId: memberAdmin,
      }).returning();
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
      await db.execute(sql`
        INSERT INTO chat_state_cache (key_prefix, cache_key, value)
        VALUES ('web', ${`active:${webThreadId(memberAdmin)}`}, '{}')
      `);

      // Seed org files, keep-org files, and Eve memory objects across all 4 slots.
      await putText(`${orgA}/team/workspace/report.txt`, "org file");
      await putText(`${orgA}/member/${adminUser}/notes.txt`, "member file");
      await putText(`${orgB}/team/workspace/keep.txt`, "keep me");

      const orgMemKey = eveMemoryObjectKey("organization", [orgA]);
      const personalMemKey = eveMemoryObjectKey("personal", [orgA, memberAdmin]);
      const channelMemKey = eveMemoryObjectKey("channel", [orgA, "slack", "T_DEL_1", "C_CHAN_1"]);
      const taskMemKey = eveMemoryObjectKey("task", [orgA, rem!.id, "org", "slack", "public", slackChat!.id]);
      const keepOrgMemKey = eveMemoryObjectKey("organization", [orgB]);
      for (const k of [orgMemKey, personalMemKey, channelMemKey, taskMemKey, keepOrgMemKey]) {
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
        slackTeamIds: snapshot.slackConnection ? [snapshot.slackConnection.slackTeamId] : [],
        slackChannelIds: snapshot.slackCacheChannelIds,
        reminders: snapshot.reminders,
        chats: snapshot.chats,
      });
      await deleteObjectKeys(objects, memKeys);

      const res = await deleteOrganizationDatabaseRecords(orgA, {
        memberIds: snapshot.members.map((m) => m.id),
        waUserIds: snapshot.waUserIds,
        slackPlaceholderUserIds: snapshot.slackPlaceholderUserIds,
      });
      assert.equal(res.deleted, true);

      // Verify DB cleanup
      assert.equal(await db.$count(tables.organization, eq(tables.organization.id, orgA)), 0);
      assert.equal(await db.$count(tables.chat, eq(tables.chat.id, webChat!.id)), 0);
      assert.equal(await db.$count(tables.user, eq(tables.user.id, exclusiveSlackUser)), 0);
      assert.equal(await db.$count(tables.user, eq(tables.user.id, sharedSlackUser)), 1);
      assert.equal(await db.$count(tables.user, eq(tables.user.id, adminUser)), 1);
      assert.equal(await db.$count(tables.member, eq(tables.member.id, memberSlackExclusive)), 0);

      // Verify OOMOL revocation trigger enqueued the deleted org connection
      const rev = await db.query.connectorRevocation.findFirst({ where: { connectedAccountId: "ca_org_del_1" } });
      assert.ok(rev);
      await db.delete(tables.connectorRevocation).where(eq(tables.connectorRevocation.id, rev.id));

      // Verify web chat_state cleared
      const remainingCache = await db.execute<{ c: bigint }>(sql`
        SELECT count(*)::bigint AS c FROM chat_state_cache WHERE key_prefix = 'web' AND cache_key = ${`active:${webThreadId(memberAdmin)}`}
      `, "objects");
      assert.equal(remainingCache[0]?.c, 0n);

      // Verify storage & memory objects cleared for orgA, untouched for orgB
      assert.equal(await objects.head(`${orgA}/team/workspace/report.txt`), null);
      assert.equal(await objects.head(`${orgA}/member/${adminUser}/notes.txt`), null);
      assert.ok(await objects.head(`${orgB}/team/workspace/keep.txt`));
      assert.equal(await objects.head(orgMemKey), null);
      assert.equal(await objects.head(personalMemKey), null);
      assert.equal(await objects.head(channelMemKey), null);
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
      await db.insert(tables.connection).values([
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
      ]);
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

      const snap = await loadKeptMemberCleanupSnapshot(orgId, regularMemberId, memberUser);
      await deletePrefixObjects(objects, `${orgId}/member/${memberUser}/`);
      await deleteObjectKeys(objects, collectMemberMemoryKeys({
        orgId,
        memberId: regularMemberId,
        personalReminders: snap.personalReminders,
        chats: snap.chats,
      }));
      const res = await deleteUserDatabaseRecords({
        userId: memberUser,
        email: memberEmail,
        keptMemberships: [{ organizationId: orgId, memberId: regularMemberId, waUserId: snap.waUserId }],
        waUserIds: [],
      });
      assert.equal(res.deleted, true);

      assert.ok(await db.query.slackAutoJoinBlock.findFirst({ where: { organizationId: orgId, email: memberEmail.toLowerCase() } }));

      // Member's private data is gone
      assert.equal(await db.$count(tables.user, eq(tables.user.id, memberUser)), 0);
      assert.equal(await db.$count(tables.chat, eq(tables.chat.id, p2pChat!.id)), 0);
      assert.equal(await db.$count(tables.reminder, eq(tables.reminder.id, personalRem!.id)), 0);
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

      // Shared team chat, message (anonymized), team reminder (anonymized), team files & org memory preserved
      const keptMsg = await db.query.message.findFirst({ where: { id: groupMsgId } });
      assert.ok(keptMsg);
      assert.equal(keptMsg.createdByUserId, null);
      const keptTeamRem = await db.query.reminder.findFirst({ where: { id: teamRem!.id } });
      assert.ok(keptTeamRem);
      assert.equal(keptTeamRem.createdByUserId, null);
      assert.ok(await objects.head(teamFile));
      assert.ok(await objects.head(orgMem));
    } finally {
      await dropTestOrgs([orgId]);
      await dropTestUsers([adminUser, memberUser]);
    }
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

      const orgRes = await deleteOrganizationDatabaseRecords(orgA, {
        memberIds: [],
        waUserIds: [],
        slackPlaceholderUserIds: [],
      });
      assert.equal(orgRes.deleted, true);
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

it("erases Teams placeholder accounts, installation state and channel and task memory on team deletion", async () => {
  const orgId = await makeTestOrg();
  const userId = await seedUser(randomUUID() + "@teams.invalid", "Teams");
  const memberId = await seedMember(orgId, userId, "member");
  const [connection] = await db.insert(tables.teamsConnection).values({
    organizationId: orgId, tenantName: "Test", teamsTenantId: orgId, serviceUrl: "https://smba.trafficmanager.net/emea/",
  }).returning();
  const channelId = JSON.stringify({ tenantId: orgId, connectionId: connection.id, conversationId: "19:c", userId: "29:u",
    conversationType: "channel", replyToActivityId: "1" });
  const [chat] = await db.insert(tables.chat).values({
    organizationId: orgId, platform: "teams", channelId, threadRootId: memberId, chatType: "group",
  }).returning();
  const key = { keyPrefix: "openwaka:teams-review", cacheKey: orgId + ":review" };
  await db.insert(tables.chatStateCache).values({ ...key, value: "test" });
  const keys = collectOrgMemoryKeys({ orgId, memberIds: [memberId], slackTeamIds: [], slackChannelIds: [], chats: [chat],
    reminders: [{ id: "task", chatId: chat.id, visibility: "org" }] }, (_, scope) => scope.join("/"));
  assert.ok(keys.includes([orgId, "teams", orgId, "19:c"].join("/")));
  assert.ok(keys.includes([orgId, "task", "org", "teams", "public", chat.id].join("/")));
  const snap = await loadOrgDeletionSnapshot(orgId);
  await deleteOrganizationDatabaseRecords(orgId, { memberIds: [memberId], waUserIds: [], slackPlaceholderUserIds: snap!.slackPlaceholderUserIds });
  assert.equal(await db.query.user.findFirst({ where: { id: userId } }), undefined);
  assert.equal(await db.query.teamsConnection.findFirst({ where: { id: connection.id } }), undefined);
  assert.equal(await db.query.chatStateCache.findFirst({ where: key }), undefined);
});

it("account deletion clears personal Teams chats, reviews and cached threads and blocks re-joining a kept team", async t => {
  const organizationId = await makeTestOrg();
  t.after(() => dropTestOrgs([organizationId]));
  const email = randomUUID() + "@example.test";
  const userId = await seedUser(email, "Former member");
  const memberId = await seedMember(organizationId, userId, "member");
  const ref = { tenantId: randomUUID(), connectionId: randomUUID(), conversationId: "19:room", userId: "29:user" };
  await db.insert(tables.chat).values([{
    organizationId, platform: "teams", threadRootId: memberId, chatType: "group",
    channelId: JSON.stringify({ ...ref, conversationType: "channel", replyToActivityId: "1" }),
  }, {
    organizationId, platform: "teams", threadRootId: memberId, chatType: "p2p",
    channelId: JSON.stringify({ ...ref, conversationType: "personal", conversationId: "private" }),
  }]);
  const review = { keyPrefix: "openwaka:teams-review", cacheKey: organizationId + ":" + memberId + ":review" };
  const thread = { keyPrefix: "openwaka:teams-thread", cacheKey: organizationId + ":" + JSON.stringify([ref.connectionId, ref.conversationId, "1"]) };
  await db.insert(tables.chatStateCache).values([review, thread].map(key => ({ ...key, value: "cached" })));
  await deleteUserDatabaseRecords({ userId, email, keptMemberships: [{ organizationId, memberId, waUserId: null }], waUserIds: [] });
  assert.ok(await db.query.teamsAutoJoinBlock.findFirst({ where: { organizationId, teamsTenantId: ref.tenantId, teamsUserId: ref.userId } }));
  assert.equal(await db.query.chat.findFirst({ where: { organizationId, platform: "teams", chatType: "p2p" } }), undefined);
  for (const key of [thread, review]) assert.equal(await db.query.chatStateCache.findFirst({ where: key }), undefined);
});
