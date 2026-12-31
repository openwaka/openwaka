import { db, deleteOrganizationDatabaseRecords, tables, whatsappBlockedCountries, whatsappKeyPrefix } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { expireWhatsappScheduledResults } from "./scheduled-delivery";
import { recordCountryBlocks } from "./whatsapp-country-block";

const DAY = 24 * 60 * 60;
const BRAZIL = "5511987654321";
const INDONESIA = "6281234567890";
const now = Math.floor(Date.now() / 1000);

after(() => db.$client.end());

/** A business number of its own, and the statuses Meta reports for it. `at` is in seconds from now. */
function number(t: TestContext) {
  const phoneNumberId = "pn-" + randomUUID();
  const row = eq(tables.chatStateCache.keyPrefix, whatsappKeyPrefix(phoneNumberId));
  t.after(() => db.delete(tables.chatStateCache).where(row));
  const report = (statuses: object[], id = phoneNumberId) => recordCountryBlocks({
    entry: [{ changes: [{ value: { metadata: { phone_number_id: id }, statuses } }] }],
  }, phoneNumberId);
  const status = (value: string, id: string, at: number, to = BRAZIL, over = {}) =>
    ({ id: "wamid." + id, status: value, timestamp: String(now + at), recipient_id: to, ...over });
  const refused = (id: string, at: number, to = BRAZIL, code: unknown = 130497) =>
    status("failed", id, at, to, { errors: [{ code, title: "Business account is restricted from messaging users in this country." }] });
  return { phoneNumberId, report, status, refused, blocked: () => whatsappBlockedCountries(phoneNumberId), rows: () => db.select().from(tables.chatStateCache).where(row) };
}

test("a refused country is remembered for seven days after the last refusal, without the phone number", async (t) => {
  const { report, status, refused, blocked, rows } = number(t);
  await report([refused("a", -100)]);
  assert.deepEqual(await blocked(), ["BR"]);
  await report([refused("b", -50), status("sent", "c", -40)]);
  const [row, ...others] = await rows();
  assert.equal(others.length, 0);
  assert.equal(row.cacheKey, "country-block:BR");
  assert.equal(row.expiresAt?.getTime(), (now - 50 + 7 * DAY) * 1000);
  assert.doesNotMatch(JSON.stringify(row), /987654321|wamid/);
});

test("other failures, other business numbers and unknown countries block nothing", async (t) => {
  const { report, refused, blocked, rows } = number(t);
  await report([refused("a", -100, BRAZIL, 131026), refused("b", -100, BRAZIL, 131047), { ...refused("c", -100), errors: undefined }]);
  await report([refused("d", -100)], "another-number");
  await report([refused("e", -100, "not-a-number"), { ...refused("f", -100), recipient_id: undefined }]);
  for (const payload of [null, {}, { entry: [{ changes: [{}] }] }]) await recordCountryBlocks(payload, "any");
  assert.deepEqual(await blocked(), []);
  assert.deepEqual(await rows(), []);
});

test("only a message sent after the refusal proves that the block is over, once it arrives", async (t) => {
  for (const arrival of ["delivered", "read"]) {
    const { report, status, refused, blocked } = number(t);
    await report([refused("refused", -100)]);
    // The person's phone was off, or they open an older message now.
    await report([status("sent", "old", -200), status(arrival, "old", -90)]);
    assert.deepEqual(await blocked(), ["BR"]);
    // Meta accepts a message first and can refuse it later.
    await report([status("sent", "new", -80)]);
    assert.deepEqual(await blocked(), ["BR"]);
    await report([status(arrival, "new", -70)]);
    assert.deepEqual(await blocked(), []);
  }
});

test("repeated, late and concurrent webhooks neither end a block nor bring it back", async (t) => {
  const { report, status, refused, blocked, rows } = number(t);
  const first = refused("a", -100), sent = status("sent", "b", -90), delivered = status("delivered", "b", -80);
  await Promise.all([1, 2, 3].map(() => report([first])));
  await Promise.all([1, 2, 3].map(() => report([sent])));
  assert.equal(JSON.parse((await rows())[0].value).length, 1);
  await Promise.all([1, 2, 3].map(() => report([delivered])));
  await report([first, sent, delivered, refused("older", -300)]);
  assert.deepEqual(await blocked(), []);
  // Another refusal starts a new block. What was sent before it no longer counts.
  await report([refused("c", -50), sent, delivered]);
  assert.deepEqual(await blocked(), ["BR"]);
});

test("two countries are independent, and a business-scoped ID names its country", async (t) => {
  const { report, status, refused, blocked } = number(t);
  await report([refused("a", -100), { ...refused("b", -100), recipient_id: undefined, recipient_user_id: "ID.123456" }]);
  assert.deepEqual(await blocked(), ["BR", "ID"]);
  await report([status("sent", "c", -90, INDONESIA), status("delivered", "c", -80, INDONESIA)]);
  assert.deepEqual(await blocked(), ["BR"]);
});

test("a block expires, the reminder sweep removes it, and deleting a member's chat state keeps the others", async (t) => {
  const { report, refused, blocked, rows } = number(t);
  await report([refused("a", -8 * DAY), refused("b", -100, INDONESIA)]);
  assert.deepEqual(await blocked(), ["ID"]);
  assert.equal((await rows()).length, 2);
  await expireWhatsappScheduledResults();
  assert.deepEqual((await rows()).map((row) => row.cacheKey), ["country-block:ID"]);
  await deleteOrganizationDatabaseRecords(randomUUID(), { memberIds: [], waUserIds: [INDONESIA], slackPlaceholderUserIds: [] });
  assert.deepEqual(await blocked(), ["ID"]);
});

test("a database failure does not reach the webhook", async (t) => {
  const { report, refused } = number(t);
  const warn = t.mock.method(console, "warn", () => {});
  t.mock.method(db, "execute", async () => { throw new Error("connection to " + BRAZIL + " lost"); });
  await report([refused("a", -100), refused("b", -100, INDONESIA)]);
  assert.equal(warn.mock.callCount(), 2);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map((call) => call.arguments)), /987654321|wamid/);
});
