import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { and, eq } from "drizzle-orm";

import { ensureChat } from "./chat";
import { db, transaction } from "./client";
import { mergeMember } from "./member-merge";
import { createReminder } from "./reminder";
import { connection, member, organization, reminder, reminderToolConsent as consent } from "./schema";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "./testing";

after(async () => { await db.$client.end(); });

/** A team with a member, an account and a task. */
async function team(t: TestContext) {
  const organizationId = await makeTestOrg(), userId = await makeTestUser();
  t.after(async () => { await dropTestOrgs([organizationId]); await dropTestUsers([userId]); });
  await makeTestMember(organizationId, userId);
  const { id: connectionId } = (await db.insert(connection).values({
    id: randomUUID(), organizationId, provider: "gmail", accountLabel: "work", status: "active", connectedAccountId: "grant", remoteUserId: organizationId,
  }).returning())[0]!;
  const { id: chatId } = await ensureChat({ organizationId, platform: "web", channelId: randomUUID(), threadRootId: randomUUID(), chatType: "p2p" });
  const { id: reminderId } = await createReminder({
    organizationId, createdByUserId: userId, chatId, title: "Report", instruction: "Send it", visibility: "org", timeZone: "UTC",
    schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] },
  });
  return { organizationId, userId, connectionId, reminderId };
}
type Team = Awaited<ReturnType<typeof team>>;
const row = ({ userId, ...rest }: Team) => ({ ...rest, approvedByUserId: userId, connectedAccountId: "grant", actionId: "gmail.send_email", fixed: { to: "a@example.test" }, variable: ["body"] });
const count = (organizationId: string) => db.$count(consent, eq(consent.organizationId, organizationId));

test("an approval cannot name another team's task, account or person", async t => {
  const [a, b] = [await team(t), await team(t)];
  await db.insert(consent).values(row(a));
  await db.insert(consent).values(row(a));
  assert.equal(await count(a.organizationId), 2, "a task may hold several for one action");
  for (const [name, foreign] of Object.entries({ reminderId: b.reminderId, connectionId: b.connectionId, approvedByUserId: b.userId, organizationId: b.organizationId })) {
    await assert.rejects(db.insert(consent).values({ ...row(a), [name]: foreign }), (error: Error & { cause?: { code?: string } }) => error.cause?.code === "23503", name);
  }
});

test("an approval goes with its task, account, membership and team", async t => {
  for (const remove of [
    (a: Team) => db.delete(reminder).where(eq(reminder.id, a.reminderId)),
    (a: Team) => db.delete(connection).where(eq(connection.id, a.connectionId)),
    (a: Team) => db.delete(member).where(and(eq(member.organizationId, a.organizationId), eq(member.userId, a.userId))),
    (a: Team) => db.delete(organization).where(eq(organization.id, a.organizationId)),
  ]) {
    const a = await team(t);
    await db.insert(consent).values(row(a));
    await remove(a);
    assert.equal(await count(a.organizationId), 0);
  }
});

test("an approval follows a person who merges two accounts", async t => {
  for (const joined of [false, true]) {
    const a = await team(t), to = await makeTestUser();
    t.after(() => dropTestUsers([to]));
    if (joined) await makeTestMember(a.organizationId, to);
    await db.insert(consent).values(row(a));
    const memberId = async (userId: string) => (await db.query.member.findFirst({ where: { organizationId: a.organizationId, userId } }))?.id;
    const input = { organizationId: a.organizationId, from: { userId: a.userId, memberId: (await memberId(a.userId))! }, to: { userId: to, memberId: await memberId(to) } };
    await transaction(tx => mergeMember(tx, input));
    assert.deepEqual((await db.select({ by: consent.approvedByUserId }).from(consent).where(eq(consent.organizationId, a.organizationId))), [{ by: to }], `already a member: ${joined}`);
  }
});
