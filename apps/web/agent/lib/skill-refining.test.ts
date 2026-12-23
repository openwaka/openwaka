import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { db, grantManualCredits, readCreditBalance, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { and, eq, sql } from "drizzle-orm";

import { readPersonalContext } from "../../lib/api/personal-context";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { refineWorkspace, refiningNight, SKILL_REFINE_FILE_PREFIX } from "./skill-refining";
import { acquireOrRenewLowBalanceLease, releaseLowBalanceLease } from "./turn-credits";

after(() => db.$client.end());
const night = () => new Date("2026-10-11T17:00:00Z");
const file = (name: string, text: string) => "---\nname: " + name + "\ndescription: Keep me\nmetadata:\n  format: short\n---\n" + text;
const repeated = (name: string, word: string) => file(name, (word + "\n").repeat(700));

async function fixture(t: TestContext, metered = false) {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: metered ? "1" : "0", WAKA_CREDIT_MARKUP: "1" });
  const id = await makeTestOrg();
  const workspace = { id, timeZone: "Asia/Singapore" };
  const users = [await makeTestUser(), await makeTestUser()];
  for (const user of users) await makeTestMember(id, user);
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, "skill-refine:"), eq(tables.chatStateCache.cacheKey, id)));
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SKILL_REFINE_FILE_PREFIX} AND cache_key LIKE ${`${id}:%`}`);
    await dropTestOrgs([id]);
    await dropTestUsers(users);
  });
  const blobs = new MemoryBlobStore();
  const team = (name: string) => id + "/team/skills/" + name + "/SKILL.md";
  const personal = (index: number) => id + "/member/" + users[index] + "/profile/context.md";
  const put = (key: string, text: string) => blobs.objects().put(key, Buffer.from(text));
  const get = async (key: string) => Buffer.from((await blobs.objects().get(key))!.bytes).toString();
  return { workspace, blobs, team, personal, put, get, users };
}

test("local night includes 01:00 and excludes 05:00, including repeated DST hours", () => {
  const local = (iso: string) => refiningNight(new Date("2026-10-11T" + iso + "Z"), "Asia/Singapore");
  assert.equal(local("16:59:59"), null);
  assert.equal(local("17:00:00"), "2026-10-12");
  assert.equal(local("20:59:59"), "2026-10-12");
  assert.equal(local("21:00:00"), null);
  for (const hour of ["05", "06"]) {
    assert.equal(refiningNight(new Date("2026-11-01T" + hour + ":15:00Z"), "America/New_York"), "2026-11-01");
  }
});

test("competing ticks claim one local night and keep every member and team file separate", async t => {
  const { workspace, blobs, team, personal, put, get, users } = await fixture(t);
  await put(personal(0), "Alice\n".repeat(700));
  await put(personal(1), "Bobbie\n".repeat(700));
  await put(team("brief"), repeated("brief", "Weekly"));
  await put(team("small"), file("small", "no").padEnd(4000, "x"));
  await put(team("off"), repeated("off", "Disabled"));
  await put(team("off").replace("SKILL.md", ".disabled"), "");
  const events = captureProductEvents(t);
  const requests: string[] = [];
  const run = () => refineWorkspace(workspace, blobs, async raw => {
    requests.push(raw);
    return { text: raw.split("\n").slice(0, raw.startsWith("---") ? 7 : 1).join("\n"), costMicrosUsd: 0 };
  }, night);
  await Promise.all([run(), run(), run()]);
  await run();
  assert.deepEqual(requests.sort(), ["Alice\n".repeat(700), "Bobbie\n".repeat(700), repeated("brief", "Weekly")].sort());
  const saved = [await events.next(), await events.next(), await events.next()];
  assert.deepEqual(saved.map(event => event.properties.source_kind).sort(), ["personal", "personal", "team"]);
  for (const event of saved) {
    assert.equal(event.event, "waka_skill_state_changed");
    assert.equal(event.properties.action, "refine");
    assert.equal(event.distinct_id, "org:" + workspace.id);
    assert.doesNotMatch(JSON.stringify(event), /Alice|Bobbie|Weekly|brief|context.md/);
  }
  await events.none();
  assert.equal(await get(team("brief")), file("brief", "Weekly"));
  assert.equal(await get(personal(0)), "Alice");
  const actor = { organizationId: workspace.id, userId: users[0]! };
  assert.ok((await readPersonalContext(actor, blobs)).refinedAt);
  await put(personal(0), "New preference");
  assert.equal((await readPersonalContext(actor, blobs)).refinedAt, undefined);
  assert.equal(await get(personal(1)), "Bobbie");
  assert.equal((await db.query.message.findMany({ where: { organizationId: workspace.id } })).length, 0);
});

test("invalid, empty, expanded and stale outputs leave the original or newer edit intact", async t => {
  const { workspace, blobs, team, personal, put, get } = await fixture(t);
  const raw = repeated("brief", "Keep these steps");
  await put(team("brief"), raw);
  await put(personal(0), "no".padEnd(3000, "a"));
  let day = 10;
  const calls: string[] = [];
  const outputs = ["", "summary", file("brief", ""), file("wrong", "hello"), file("brief", "hello").replace("Keep me", "Changed"), raw + "more", file("brief", "short")];
  for (const text of outputs) {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SKILL_REFINE_FILE_PREFIX} AND cache_key LIKE ${`${workspace.id}:%`}`);
    await refineWorkspace(workspace, blobs, async input => {
      calls.push(input);
      if (text === outputs.at(-1)) await put(team("brief"), file("brief", "newer edit"));
      return { text, costMicrosUsd: 0 };
    }, () => new Date(Date.UTC(2026, 9, day, 17)));
    assert.equal(await get(team("brief")), text === outputs.at(-1) ? file("brief", "newer edit") : raw);
    day++;
  }
  assert.deepEqual(calls, outputs.map(() => raw));
});

test("personal Markdown deduplicates across nights and rejects headers, empty results and concurrent overwrites", async t => {
  const { workspace, blobs, personal, put, get } = await fixture(t);
  const path = personal(0);
  const text = "Summarize decisions.\n".repeat(200);
  await put(path, text);
  let calls = 0;
  const run = (day: number, output: string, edit?: string) => refineWorkspace(workspace, blobs, async () => {
    calls++;
    if (edit) await put(path, edit);
    return { text: output, costMicrosUsd: 0 };
  }, () => new Date(Date.UTC(2026, 9, day, 17)));
  const shorter = text.slice(0, 3500);
  await run(10, shorter);
  await run(11, "Would run again");
  assert.equal(calls, 1);
  assert.equal(await get(path), shorter);
  await put(path, text);
  await run(12, file("brief", "Unwanted header"));
  assert.equal(await get(path), text);
  await put(path, text + "New preference");
  await run(13, "   ");
  assert.equal(await get(path), text + "New preference");
  await put(path, text);
  await run(14, "Shorter", "Newer edit");
  assert.equal(await get(path), "Newer edit");
  assert.equal(calls, 4);
});

test("unchanged files are skipped on subsequent nights until edited again", async t => {
  const { workspace, blobs, team, put, get } = await fixture(t);
  const initial = repeated("brief", "Detailed rule");
  const shorterStillLong = file("brief", ("Tighter rule\n").repeat(360));
  assert.ok(Buffer.byteLength(shorterStillLong) > 4000 && Buffer.byteLength(shorterStillLong) < Buffer.byteLength(initial));
  await put(team("brief"), initial);
  let calls = 0;
  const run = (day: number, next: string) => refineWorkspace(workspace, blobs, async () => {
    calls++;
    return { text: next, costMicrosUsd: 0 };
  }, () => new Date(Date.UTC(2026, 9, day, 17)));

  // Night 1 compacts once and records the new sha256.
  await run(10, shorterStillLong);
  assert.equal(calls, 1);
  assert.equal(await get(team("brief")), shorterStillLong);

  // Night 2 sees the same sha256 (>4000 bytes) and skips without calling the model or shrinking further.
  await run(11, file("brief", "Would shrink again"));
  assert.equal(calls, 1);
  assert.equal(await get(team("brief")), shorterStillLong);

  // An edit changes the sha256, so Night 3 refines once, and Night 4 skips even when Night 3 returned unchanged.
  const edited = shorterStillLong + "New rule\n";
  await put(team("brief"), edited);
  await run(12, edited);
  assert.equal(calls, 2);
  await run(13, file("brief", "Should skip unchanged"));
  assert.equal(calls, 2);
  assert.equal(await get(team("brief")), edited);
});

test("exhaustion and competing leases skip generation, and rejected output is still charged silently", async t => {
  const { workspace, blobs, team, put, get } = await fixture(t, true);
  const orgId = workspace.id;
  const raw = repeated("brief", "Important");
  await put(team("brief"), raw);
  let calls = 0;
  const run = (day: number) => refineWorkspace(workspace, blobs, async () => {
    calls++;
    return { text: "invalid", costMicrosUsd: 500 };
  }, () => new Date(Date.UTC(2026, 9, day, 17)));
  await run(10);
  assert.equal(calls, 0);
  await grantManualCredits(orgId, BigInt(1000));
  const other = { orgId, sessionId: "chat", turnId: "busy" };
  assert.equal((await acquireOrRenewLowBalanceLease(other)).status, "acquired");
  await run(11);
  assert.equal(calls, 0);
  await releaseLowBalanceLease(other);
  await run(12);
  assert.equal(calls, 1);
  assert.equal(await get(team("brief")), raw);
  assert.equal(await readCreditBalance(orgId), BigInt(500));
  assert.equal(await db.query.chatStateLocks.findFirst({ where: { threadId: orgId } }), undefined);
  const messages = await db.query.message.findMany({ where: { organizationId: orgId } });
  assert.equal(messages.length, 2);
  for (const message of messages) assert.deepEqual(message.parts, []);
});
