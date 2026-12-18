import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";

import { db, hasDatabaseError } from "./client";
import { chatStateCache, member, teamsAutoJoinBlock, teamsChannelPolicy } from "./schema";
import { blockTeamsAutoJoin, consumeTeamsBindCode, disconnectTeams, startTeamsBinding, teamsBindCodeIn } from "./teams-binding";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "./testing";

test("Teams codes are hashed, short-lived, admin-only and redeemed exactly once under contention", async t => {
  const organizationId = await makeTestOrg();
  const other = await makeTestOrg();
  const createdById = await makeTestUser();
  t.after(async () => { await dropTestOrgs([organizationId, other]); await dropTestUsers([createdById]); });
  await assert.rejects(startTeamsBinding(organizationId, createdById), /admin_required/);
  await db.insert(member).values([organizationId, other].map(id => ({ id, organizationId: id, userId: createdById, role: "admin" })));
  const tenant = { teamsTenantId: randomUUID(), serviceUrl: "https://smba.trafficmanager.net/emea/", tenantName: "Example" };
  const consume = (code: string) => consumeTeamsBindCode({ ...tenant, code });
  const expired = await startTeamsBinding(organizationId, createdById, new Date(Date.now() - 610_000));
  assert.equal(await consume(expired.code), null);
  const now = new Date();
  const { code, expiresAt } = await startTeamsBinding(organizationId, createdById, now);
  assert.equal(expiresAt.getTime() - now.getTime(), 600_000);
  assert.match(code, /^TEAMS(-[A-Z2-9]{4}){4}$/);
  assert.equal(teamsBindCodeIn(code.toLowerCase()), code);
  assert.equal(teamsBindCodeIn(" ".repeat(120) + code), undefined);
  assert.match((await db.query.teamsBindCode.findFirst({ where: { organizationId } }))!.codeHash, /^[a-f0-9]{64}$/);
  assert.equal(await consumeTeamsBindCode({ ...tenant, code, serviceUrl: "https://untrusted.example/" }), null);
  const claimed = (await Promise.all([consume(code), consume(code)])).filter(Boolean);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0]?.organizationId, organizationId);
  assert.equal(await consume((await startTeamsBinding(other, createdById)).code), null);
  const again = await startTeamsBinding(organizationId, createdById);
  assert.equal((await consume(again.code))?.id, claimed[0]?.id);
  const moved = await startTeamsBinding(organizationId, createdById);
  assert.equal(await consumeTeamsBindCode({ ...tenant, teamsTenantId: randomUUID(), code: moved.code }), null);
  const revoked = await startTeamsBinding(organizationId, createdById);
  await db.update(member).set({ role: "member" }).where(eq(member.organizationId, organizationId));
  assert.equal(await consume(revoked.code), null);
});

test("Teams channel policies enforce review defaults and disconnect clears state but retains removals", async t => {
  const organizationId = await makeTestOrg();
  t.after(() => dropTestOrgs([organizationId]));
  const scope = { organizationId, teamsTenantId: randomUUID(), teamsConversationId: "19:room" };
  const [row] = await db.insert(teamsChannelPolicy).values(scope).returning();
  assert.deepEqual([row.allowExternalPrompt, row.replyMode, row.scheduledMode], [false, "preview", "preview"]);
  for (const invalid of [{ allowExternalPrompt: true }, { replyMode: "invalid" }, { scheduledMode: "invalid" }]) {
    await assert.rejects(db.update(teamsChannelPolicy).set(invalid).where(eq(teamsChannelPolicy.id, row.id)).execute(),
      error => hasDatabaseError(error, "23514"));
  }
  await db.update(teamsChannelPolicy).set({ allowExternalPrompt: true, replyMode: "auto" }).where(eq(teamsChannelPolicy.id, row.id));
  await assert.rejects(db.insert(teamsChannelPolicy).values(scope).execute(), error => hasDatabaseError(error, "23505"));
  await blockTeamsAutoJoin(organizationId, scope.teamsTenantId, "29:user");
  await blockTeamsAutoJoin(organizationId, scope.teamsTenantId, "29:user");
  const key = { keyPrefix: "openwaka:teams-thread", cacheKey: organizationId + ":test" };
  await db.insert(chatStateCache).values({ ...key, value: "[]" });
  await disconnectTeams(organizationId);
  assert.equal(await db.query.chatStateCache.findFirst({ where: key }), undefined);
  assert.equal(await db.query.teamsChannelPolicy.findFirst({ where: scope }), undefined);
  assert.equal(await db.$count(teamsAutoJoinBlock, eq(teamsAutoJoinBlock.organizationId, organizationId)), 1);
});
