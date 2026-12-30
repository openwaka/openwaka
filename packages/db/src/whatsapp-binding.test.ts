import * as tables from "./schema";
import { requireRow } from "./client";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, describe, it } from "node:test";

import { hashWhatsappBindCode } from "./whatsapp.ts";
import { db } from "./client.ts";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import {
  confirmWhatsappTeamNumber,
  consumeWhatsappBindCode,
  deleteWhatsappBinding,
  resolveWhatsappMove,
  startWhatsappBinding,
  whatsappBindingView,
  whatsappMemberOf,
} from "./whatsapp-binding.ts";

const TEAM = "15550001111";
const PHONE_NUMBER_ID = `pn${randomUUID().replace(/-/g, "").slice(0, 10)}`;
const orgs = new Set<string>();
const users = new Set<string>();

after(async () => {
  await dropTestOrgs(orgs);
  await dropTestUsers(users);
  await db.execute(sql`DELETE FROM chat_state_lists WHERE key_prefix = ${`whatsapp:${PHONE_NUMBER_ID}`}`);
  await db.$client.end();
});

async function member(orgName = "Shop"): Promise<{ organizationId: string; userId: string; memberId: string }> {
  const organizationId = await makeTestOrg(`wa_${randomUUID()}`);
  await db.update(tables.organization).set({ name: orgName }).where(eq(tables.organization.id, organizationId)).returning().then(([row]) => requireRow(row));
  const userId = await makeTestUser();
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, userId));
  orgs.add(organizationId);
  users.add(userId);
  await makeTestMember(organizationId, userId);
  return { organizationId, userId, memberId: `m-${organizationId}-${userId}` };
}

async function seedHistory(waUserId: string): Promise<void> {
  const keyPrefix = `whatsapp:${PHONE_NUMBER_ID}`;
  await db.execute(sql`
    INSERT INTO chat_state_lists (key_prefix, list_key, value, expires_at)
    VALUES (${keyPrefix}, ${`msg-history:${keyPrefix}:${waUserId}`}, '{}', now() + interval '1 day')
  `);
}

async function historyRows(waUserId: string): Promise<number> {
  const keyPrefix = `whatsapp:${PHONE_NUMBER_ID}`;
  const rows = await db.execute<{ count: bigint }>(sql`
    SELECT count(*)::bigint AS count FROM chat_state_lists
    WHERE key_prefix = ${keyPrefix} AND list_key = ${`msg-history:${keyPrefix}:${waUserId}`}
  `, "objects");
  return Number(rows[0]?.count ?? 0);
}

describe("whatsapp binding", () => {
  it("links the account that sends the code, once", async () => {
    const shop = await member("Shop One");
    const waUserId = `1555${Date.now()}`;
    const { code, expiresAt } = await startWhatsappBinding(shop.memberId);
    assert.ok(expiresAt.getTime() > Date.now());
    assert.deepEqual(await whatsappBindingView(shop.memberId, TEAM), { linked: false, aiChatAvailable: null, country: null, linkedAt: null, pendingUntil: expiresAt });
    const stored = await db.query.whatsappBinding.findFirst({ where: { memberId: shop.memberId } }).then(requireRow);
    assert.notEqual(stored.codeHash, code);

    const linked = await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(code), waUserId, teamNumber: TEAM });
    assert.deepEqual(linked, {
      status: "linked",
      organizationId: shop.organizationId,
      organizationName: "Shop One",
      userId: shop.userId,
      memberId: shop.memberId,
    });
    assert.deepEqual(await whatsappMemberOf(waUserId), { memberId: shop.memberId, organizationId: shop.organizationId, userId: shop.userId });
    const view = await whatsappBindingView(shop.memberId, TEAM);
    assert.equal(view.linked, true);
    assert.equal(view.pendingUntil, null);

    // The code is cleared when it is used: sending it again does nothing.
    assert.deepEqual(await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(code), waUserId, teamNumber: TEAM }), { status: "invalid" });
  });

  it("rejects an expired code", async () => {
    const shop = await member();
    const { code } = await startWhatsappBinding(shop.memberId, new Date(Date.now() - 11 * 60 * 1000));
    const waUserId = `1666${Date.now()}`;
    assert.deepEqual(await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(code), waUserId, teamNumber: TEAM }), { status: "invalid" });
    assert.equal(await whatsappMemberOf(waUserId), null);
    assert.equal((await whatsappBindingView(shop.memberId, TEAM)).pendingUntil, null);
  });

  it("moves an account to the member who sends a new code and deletes its old thread history", async () => {
    const first = await member("First");
    const second = await member("Second");
    const waUserId = `1777${Date.now()}`;
    const other = `1888${Date.now()}`;
    const one = await startWhatsappBinding(first.memberId);
    assert.equal((await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(one.code), waUserId, teamNumber: TEAM })).status, "linked");
    await seedHistory(waUserId);
    await seedHistory(other);

    const two = await startWhatsappBinding(second.memberId);
    const prompt = await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(two.code), waUserId, teamNumber: TEAM });
    assert.deepEqual(prompt, { status: "confirmation_required", currentTeam: "First", targetTeam: "Second", targetEmail: second.userId + "@test.waka.invalid" });
    assert.equal((await whatsappMemberOf(waUserId))?.memberId, first.memberId);
    const moved = await resolveWhatsappMove(waUserId, TEAM, "confirm");
    assert.equal(moved.status === "linked" && moved.organizationId, second.organizationId);
    assert.deepEqual(await whatsappMemberOf(waUserId), { memberId: second.memberId, organizationId: second.organizationId, userId: second.userId });
    // The first member had no pending code, so the row is gone.
    assert.equal(await db.query.whatsappBinding.findFirst({ where: { memberId: first.memberId } }).then((row) => row ?? null), null);
    assert.equal(await historyRows(waUserId), 0);
    assert.equal(await historyRows(other), 1);
  });

  it("keeps the previous member's pending code when the account moves", async () => {
    const first = await member();
    const second = await member();
    const waUserId = `1999${Date.now()}`;
    const one = await startWhatsappBinding(first.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(one.code), waUserId, teamNumber: TEAM });
    const pending = await startWhatsappBinding(first.memberId);
    const two = await startWhatsappBinding(second.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(two.code), waUserId, teamNumber: TEAM });
    await resolveWhatsappMove(waUserId, TEAM, "confirm");
    assert.deepEqual(await whatsappBindingView(first.memberId, TEAM), { linked: false, aiChatAvailable: null, country: null, linkedAt: null, pendingUntil: pending.expiresAt });
  });

  it("stops guesses at both rolling failure budgets and releases them after expiry", async () => {
    const sender = randomUUID();
    const target = await member();
    const valid = hashWhatsappBindCode((await startWhatsappBinding(target.memberId)).code);
    const attempt = (codeHash: string, waUserId = sender) => consumeWhatsappBindCode({ codeHash, waUserId, teamNumber: TEAM });
    const concurrent = await Promise.all(Array.from({ length: 6 }, () => attempt("invalid")));
    assert.equal(concurrent.filter(result => result.status === "invalid").length, 5);
    assert.equal(concurrent.filter(result => result.status === "rate_limited").length, 1);
    assert.equal((await attempt(valid)).status, "rate_limited");
    // Fill the rest of the global budget with distinct senders in the disposable test database.
    const quota = eq(tables.verification.identifier, "whatsapp-bind-failure");
    const existing = await db.$count(tables.verification, quota);
    for (let i = existing; i < 100; i++) assert.equal((await attempt("invalid", randomUUID())).status, "invalid");
    assert.equal((await attempt(valid, randomUUID())).status, "rate_limited");
    await db.update(tables.verification).set({ expiresAt: new Date(Date.now() - 60_000) }).where(quota);
    assert.equal((await attempt(valid)).status, "linked");
  });

  it("unlinks, and drops the row with the member", async () => {
    const shop = await member();
    const waUserId = `1444${Date.now()}`;
    const { code } = await startWhatsappBinding(shop.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(code), waUserId, teamNumber: TEAM });
    await seedHistory(waUserId);
    assert.equal(await deleteWhatsappBinding(shop.memberId), true);
    assert.equal(await deleteWhatsappBinding(shop.memberId), false);
    assert.equal(await whatsappMemberOf(waUserId), null);
    assert.equal(await historyRows(waUserId), 0);

    const again = await startWhatsappBinding(shop.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(again.code), waUserId, teamNumber: TEAM });
    await seedHistory(waUserId);
    await db.delete(tables.member).where(eq(tables.member.id, shop.memberId)).returning().then(([row]) => requireRow(row));
    assert.equal(await db.query.whatsappBinding.findFirst({ where: { memberId: shop.memberId } }).then((row) => row ?? null), null);
    assert.equal(await historyRows(waUserId), 0);
  });

  it("refuses a row with neither a code nor an account", async () => {
    const shop = await member();
    await assert.rejects(db.execute(sql`INSERT INTO whatsapp_binding ("memberId") VALUES (${shop.memberId})`));
    await assert.rejects(
      db.execute(sql`INSERT INTO whatsapp_binding ("memberId", "codeHash") VALUES (${shop.memberId}, 'abc')`),
    );
  });

  it("stores the number a link was made through and shows it connected only for that number", async () => {
    const shop = await member();
    const waUserId = `1222${Date.now()}`;
    const { code } = await startWhatsappBinding(shop.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(code), waUserId, teamNumber: TEAM });
    assert.equal((await db.query.whatsappBinding.findFirst({ where: { memberId: shop.memberId } }).then(requireRow)).teamNumber, TEAM);
    assert.equal((await whatsappBindingView(shop.memberId, TEAM)).linked, true);
    // The admin pairs another number: the same link is not connected through it.
    const changed = await whatsappBindingView(shop.memberId, "15550002222");
    assert.deepEqual([changed.linked, changed.linkedAt, changed.aiChatAvailable], [false, null, null]);
    // Without a number to compare (Cloud without a display number) it stays as it was.
    assert.equal((await whatsappBindingView(shop.memberId, null)).linked, true);
  });

  it("shows a link with no stored number as not connected, and connects it when the member writes to the current number", async () => {
    const shop = await member();
    const waUserId = `1333${Date.now()}`;
    await db.insert(tables.whatsappBinding).values({ memberId: shop.memberId, waUserId, boundAt: new Date() });
    assert.equal((await whatsappBindingView(shop.memberId, TEAM)).linked, false);
    await confirmWhatsappTeamNumber(shop.memberId, TEAM);
    assert.equal((await whatsappBindingView(shop.memberId, TEAM)).linked, true);
    // A pending code without a linked account is not connected by this.
    const pending = await member();
    await startWhatsappBinding(pending.memberId);
    await confirmWhatsappTeamNumber(pending.memberId, TEAM);
    assert.equal((await db.query.whatsappBinding.findFirst({ where: { memberId: pending.memberId } }).then(requireRow)).teamNumber, null);
  });

  it("links again through the current number when the number changed", async () => {
    const shop = await member();
    const waUserId = `1555${Date.now()}`;
    const first = await startWhatsappBinding(shop.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(first.code), waUserId, teamNumber: "15550002222" });
    assert.equal((await whatsappBindingView(shop.memberId, TEAM)).linked, false);
    const again = await startWhatsappBinding(shop.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(again.code), waUserId, teamNumber: TEAM });
    assert.equal((await whatsappBindingView(shop.memberId, TEAM)).linked, true);
  });

  it("signs out an orphaned @whatsapp.invalid account when its number moves to another user, unless it holds an active subscription", async () => {
    const seedSession = async (userId: string) => {
      const id = `sess_${randomUUID()}`;
      await db.insert(tables.session).values({
        id,
        userId,
        token: `tok_${randomUUID()}`,
        expiresAt: new Date(Date.now() + 3600_000),
      });
    };

    // Case 1: Placeholder user without active subscription → session revoked on rebind.
    const orphan = await member("Orphan WA");
    await db.update(tables.user).set({ email: `wa-${randomUUID().slice(0, 12)}@whatsapp.invalid` }).where(eq(tables.user.id, orphan.userId));
    await seedSession(orphan.userId);
    const emailUser = await member("Email Team");
    await seedSession(emailUser.userId);
    const waUserId1 = `15551${Date.now()}`;
    const c1 = await startWhatsappBinding(orphan.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(c1.code), waUserId: waUserId1, teamNumber: TEAM });
    const c2 = await startWhatsappBinding(emailUser.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(c2.code), waUserId: waUserId1, teamNumber: TEAM });
    await resolveWhatsappMove(waUserId1, TEAM, "confirm");
    assert.equal(await db.$count(tables.session, eq(tables.session.userId, orphan.userId)), 0);
    assert.equal(await db.$count(tables.session, eq(tables.session.userId, emailUser.userId)), 1);

    // Case 2: Real email user keeps sessions when its number moves to another user.
    const thirdUser = await member("Third Team");
    const c3 = await startWhatsappBinding(thirdUser.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(c3.code), waUserId: waUserId1, teamNumber: TEAM });
    await resolveWhatsappMove(waUserId1, TEAM, "confirm");
    assert.equal(await db.$count(tables.session, eq(tables.session.userId, emailUser.userId)), 1);

    // Case 3: Placeholder user with an active paid subscription keeps its session.
    const subscribed = await member("Paid WA");
    await db.update(tables.user).set({ email: `wa-${randomUUID().slice(0, 12)}@whatsapp.invalid` }).where(eq(tables.user.id, subscribed.userId));
    await seedSession(subscribed.userId);
    await db.insert(tables.subscription).values({
      id: `subrow_${randomUUID()}`,
      plan: "20k",
      referenceId: subscribed.organizationId,
      stripeSubscriptionId: `sub_test_${randomUUID().slice(0, 10)}`,
      status: "active",
    });
    const waUserId2 = `15552${Date.now()}`;
    const c4 = await startWhatsappBinding(subscribed.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(c4.code), waUserId: waUserId2, teamNumber: TEAM });
    const c5 = await startWhatsappBinding(thirdUser.memberId);
    await consumeWhatsappBindCode({ codeHash: hashWhatsappBindCode(c5.code), waUserId: waUserId2, teamNumber: TEAM });
    await resolveWhatsappMove(waUserId2, TEAM, "confirm");
    assert.equal(await db.$count(tables.session, eq(tables.session.userId, subscribed.userId)), 1);
  });
});
