import * as tables from "./schema";
import { requireRow } from "./client";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { resolveBinding } from "./channel-rebind";
import { db } from "./client.ts";
import { consumeTelegramCode, resolveTelegramMove, startTelegramBinding, telegramMemberOf } from "./telegram-binding.ts";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";

const orgs = new Set<string>();
const users = new Set<string>();

after(async () => {
  await dropTestOrgs(orgs);
  await dropTestUsers(users);
  await db.$client.end();
});

async function member() {
  const orgId = await makeTestOrg(`tg_${randomUUID()}`);
  orgs.add(orgId);
  const userId = await makeTestUser();
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, userId));
  users.add(userId);
  await makeTestMember(orgId, userId);
  return `m-${orgId}-${userId}`;
}

test("Telegram consumes only the current unexpired code, once even across concurrent updates", async () => {
  const memberId = await member();
  const expired = await startTelegramBinding(memberId, new Date(Date.now() - 11 * 60_000));
  assert.equal((await consumeTelegramCode("123", expired.code)).status, "invalid");
  const replaced = await startTelegramBinding(memberId);
  const pending = await startTelegramBinding(memberId);
  assert.equal((await consumeTelegramCode("123", replaced.code)).status, "invalid");
  assert.notEqual((await db.query.telegramBinding.findFirst({ where: { memberId } }).then(requireRow)).codeHash, pending.code);

  const outcomes = await Promise.all([consumeTelegramCode("123", pending.code), consumeTelegramCode("456", pending.code)]);
  assert.equal(outcomes.filter((outcome) => outcome.status === "linked").length, 1);
  assert.equal((await consumeTelegramCode("789", pending.code)).status, "invalid");
  assert.equal((await telegramMemberOf(outcomes[0].status === "linked" ? "123" : "456"))?.memberId, memberId);
});

test("binding code deadlines survive a change of database session time zone", async () => {
  const memberId = await member();
  for (const [issuedAt, expected] of [[Date.now(), "ready"], [Date.now() - 11 * 60_000, "invalid"]] as const) {
    const { expiresAt } = await startTelegramBinding(memberId, new Date(issuedAt));
    const stored = await db.query.telegramBinding.findFirst({ where: { memberId } }).then(requireRow);
    assert.deepEqual(stored.codeExpiresAt, expiresAt);
    assert.ok(stored.codeHash);
    const request = { codeHash: stored.codeHash };
    await db.transaction(async tx => {
      for (const zone of ["Asia/Shanghai", "America/Los_Angeles"]) {
        await tx.execute(sql`SELECT set_config('TimeZone', ${zone}, true)`);
        assert.equal((await resolveBinding(tx, "telegram", "789", request)).status, expected, zone);
      }
    });
  }
});

test("moving a Telegram account to another member preserves their pending codes and replaces an old account", async () => {
  const first = await member();
  const second = await member();
  assert.equal((await consumeTelegramCode("567", (await startTelegramBinding(first)).code)).status, "linked");
  assert.equal((await consumeTelegramCode("890", (await startTelegramBinding(second)).code)).status, "linked");
  const pending = await startTelegramBinding(first);
  assert.equal((await telegramMemberOf("567"))?.memberId, first);

  const code = (await startTelegramBinding(second)).code;
  assert.equal((await consumeTelegramCode("567", code)).status, "confirmation_required");
  assert.equal((await telegramMemberOf("567"))?.memberId, first);
  assert.equal((await consumeTelegramCode("567", code)).status, "move_pending");
  assert.equal((await resolveTelegramMove("890", "confirm")).status, "no_pending_move");
  assert.equal((await resolveTelegramMove("567", "cancel")).status, "cancelled");
  assert.equal((await resolveTelegramMove("567", "confirm")).status, "no_pending_move");
  assert.equal((await consumeTelegramCode("567", code)).status, "confirmation_required");
  await db.update(tables.verification).set({ expiresAt: new Date(0) }).where(eq(tables.verification.id, "rebind:telegram:567"));
  assert.equal((await resolveTelegramMove("567", "confirm")).status, "invalid");
  assert.equal((await consumeTelegramCode("567", code)).status, "confirmation_required");
  assert.equal((await resolveTelegramMove("567", "confirm")).status, "linked");
  assert.equal((await telegramMemberOf("567"))?.memberId, second);
  assert.equal(await telegramMemberOf("890"), null);
  assert.equal((await consumeTelegramCode("890", pending.code)).status, "linked");
  assert.equal((await telegramMemberOf("890"))?.memberId, first);

  await db.delete(tables.member).where(eq(tables.member.id, second)).returning().then(([row]) => requireRow(row));
  assert.equal(await telegramMemberOf("567"), null);
});
