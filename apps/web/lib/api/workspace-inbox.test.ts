import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  addWorkspaceInboxSender, db, deleteOrganizationDatabaseRecords, ensureWorkspaceInbox,
  isAllowedInboxSender, listWorkspaceInboxSenders, normalizeInboxSender, tables,
} from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { GET } from "../../app/api/orgs/[orgId]/inbound-email/route";
import { POST } from "../../app/api/orgs/[orgId]/inbound-email/senders/route";
import { DELETE } from "../../app/api/orgs/[orgId]/inbound-email/senders/[senderId]/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";

after(() => db.$client.end());

test("inbox rules require a mailbox or an exact host and default to deny", () => {
  const email = normalizeInboxSender("  JANE+work@ACME.com ")!;
  const domain = normalizeInboxSender(" Acme.com ")!;
  assert.deepEqual(email, { pattern: "jane+work@acme.com", kind: "email" });
  assert.equal(isAllowedInboxSender([], email.pattern), false);
  assert.equal(isAllowedInboxSender([email], "Jane+Work@ACME.com"), true);
  assert.equal(isAllowedInboxSender([email], "jane@acme.com"), false);
  assert.equal(isAllowedInboxSender([domain], "Other@ACME.COM"), true);
  for (const invalid of ["", "x@evilacme.com", "x@sub.acme.com", "x@acme.com.net", "x@a@acme.com", "@acme.com", "acme.com"]) {
    assert.equal(isAllowedInboxSender([domain], invalid), false, invalid);
  }
  for (const input of [null, 42, "@acme.com", "a..b@acme.com", "a b@acme.com", "*.com", "*@acme.com", "com", "x@com",
    "a@b@c.com", "a.-biz.com", "example..com", "example.com.", "127.0.0.1", "A <a@b.com>", "a".repeat(65) + "@b.com"]) {
    assert.equal(normalizeInboxSender(input), null, String(input));
  }
});

test("parallel setup returns one stable address, deletion preserves unrelated rules and clears team receipts", async t => {
  const orgId = await makeTestOrg(), other = await makeTestOrg(), userId = await makeTestUser();
  t.after(() => dropTestOrgs([orgId, other]));
  t.after(() => dropTestUsers([userId]));
  const rows = await Promise.all(Array.from({ length: 6 }, () => ensureWorkspaceInbox(orgId, "Our TEAM ".repeat(15))));
  assert.equal(new Set(rows.map(r => r.localPart)).size, 1);
  assert.match(rows[0].localPart, /^[a-z0-9-]{1,64}$/);
  assert.equal((await ensureWorkspaceInbox(orgId, "changed")).localPart, rows[0].localPart);
  const keyPrefix = "inbound-email:" + orgId;
  await db.insert(tables.chatStateCache).values({ keyPrefix, cacheKey: "message", value: "true" });
  for (const organizationId of [orgId, other]) {
    await addWorkspaceInboxSender({ organizationId, addedByUserId: userId, pattern: "Acme.com", kind: "domain" });
  }
  await dropTestUsers([userId]);
  assert.equal((await db.query.workspaceInboxSender.findFirst({ where: { organizationId: other } }))?.addedByUserId, null);
  await deleteOrganizationDatabaseRecords(orgId, { memberIds: [], waUserIds: [], slackPlaceholderUserIds: [] });
  assert.equal(await db.query.workspaceInbox.findFirst({ where: { organizationId: orgId } }), undefined);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix } }), undefined);
  assert.equal((await listWorkspaceInboxSenders(orgId)).length, 0);
  assert.equal((await listWorkspaceInboxSenders(other)).length, 1);
});

test("only admins can opt in, add or remove. Reads never re-seed an empty inbox", async t => {
  const orgId = await makeTestOrg(), other = await makeTestOrg(), admin = await makeTestUser(), member = await makeTestUser();
  t.mock.property(process, "env", { ...process.env, WAKA_INBOUND_EMAIL_DOMAIN: "", WAKA_INBOUND_EMAIL_WEBHOOK_SECRET: orgId });
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId, other]);
    await dropTestUsers([admin, member]);
  });
  await makeTestMember(orgId, admin);
  await makeTestMember(other, admin);
  await makeTestMember(orgId, member);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  const request = new Request("http://localhost/");
  const get = () => GET(request, { params: Promise.resolve({ orgId }) });
  const add = (input: unknown) => POST(new Request(request, { method: "POST", body: JSON.stringify({ input }) }), { params: Promise.resolve({ orgId }) });
  const remove = (senderId: string, team = orgId) => DELETE(request, { params: Promise.resolve({ orgId: team, senderId }) });
  setSessionResolverForTests(async () => null);
  assert.equal((await get()).status, 401);
  setSessionResolverForTests(async () => admin);
  assert.deepEqual(await (await get()).json(), { configured: false, address: null, localPart: null, domain: null, canManage: true, senders: [] });
  process.env.WAKA_INBOUND_EMAIL_DOMAIN = "inbox.example.test";
  const inbox = await (await get()).json();
  assert.equal(inbox.configured, true);
  assert.equal(inbox.address, inbox.localPart + "@inbox.example.test");
  assert.equal(inbox.senders.length, 0);
  for (const input of ["@acme.com", "*.example.com", "bad domain", "com", "abc@"]) assert.equal((await add(input)).status, 400);
  const events = captureProductEvents(t);
  const mine = admin.toLowerCase() + "@test.waka.invalid";
  const result = await (await add(mine)).json();
  assert.equal(result.senders[0].pattern, mine);
  const id = result.senders[0].id;
  assert.equal((await (await add(mine.toUpperCase())).json()).changed, false);
  assert.equal((await (await remove(id, other)).json()).changed, false);
  setSessionResolverForTests(async () => member);
  const read = await (await get()).json();
  assert.equal(read.canManage, false);
  assert.deepEqual(read.senders, result.senders);
  assert.equal((await add("acme.com")).status, 403);
  assert.equal((await remove(id)).status, 403);
  assert.equal((await remove(id, other)).status, 404);
  setSessionResolverForTests(async () => admin);
  assert.deepEqual((await (await remove(id)).json()).senders, []);
  assert.deepEqual((await (await get()).json()).senders, []);
  for (const action of ["add", "remove"]) {
    const event = await events.next();
    assert.equal(event.event, "waka_inbox_sender_changed");
    assert.equal(event.properties.action, action);
    assert.equal(event.properties.org_id, orgId);
    assert.equal(JSON.stringify(event).includes(mine), false);
  }
  delete process.env.POSTHOG_KEY;
  assert.equal((await add("acme.com")).status, 200);
  await events.none();
});
