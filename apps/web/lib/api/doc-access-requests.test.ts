import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { db, DOC_REQUEST_PREFIX, docDataConfirmation, listDocAccessMembers, publishDoc, tables, updateDoc } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";

import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { canOpenDoc, claimDocRequest, decideDocRequest, readDocRequest } from "./doc-access-requests";

const orgs: string[] = [], users: string[] = [];
after(async () => {
  await dropTestOrgs(orgs);
  await dropTestUsers(users);
  await db.$client.end();
});

const cache = tables.chatStateCache;
const blobs = new MemoryBlobStore();
type LiveData = NonNullable<Parameters<typeof publishDoc>[0]["data"]>;

/** A team with a private Doc by Ada. Omar is an admin, and Mia, Ben and Kim are members. */
async function team() {
  const organizationId = await makeTestOrg();
  orgs.push(organizationId);
  const join = async (role: "admin" | "member" = "member", org = organizationId) => {
    const userId = await makeTestUser();
    users.push(userId);
    await makeTestMember(org, userId);
    const [member] = await db.update(tables.member).set({ role }).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, userId))).returning();
    return { userId, organizationId: org, memberId: member!.id };
  };
  const [ada, omar, mia, ben, kim] = [await join(), await join("admin"), await join(), await join(), await join()];
  const publish = async (title: string, data?: LiveData) => {
    const html = Buffer.from(`<!doctype html><html><head><title>T</title></head><body>${title}</body></html>`);
    const { doc, version } = await publishDoc({
      actor: ada, blobs, title, source: html, bytes: html, assets: [], sourceFormat: "html", visibility: "specific",
      ...(data && { data, confirmData: await docDataConfirmation(null, data, "specific", []) }),
    });
    return { docId: doc.id, versionId: version.id };
  };
  const { docId } = await publish("Q3 plan");
  const readers = async (id = docId) => (await listDocAccessMembers(ada, id)).map(reader => reader.memberId).sort();
  return { organizationId, join, ada, omar, mia, ben, kim, publish, docId, readers };
}

const rowsOf = (memberId: string) => db.select().from(cache).where(eq(cache.keyPrefix, DOC_REQUEST_PREFIX + memberId));
const age = (memberId: string, docId: string, interval: number) => db.update(cache).set({ expiresAt: new Date(Date.now() + interval) })
  .where(and(eq(cache.keyPrefix, DOC_REQUEST_PREFIX + memberId), eq(cache.cacheKey, docId)));
const DAY = 24 * 60 * 60_000;
/** Moves the last answer into the past. */
const answeredAgo = (memberId: string, ago: number) => db.update(cache).set({ updatedAt: new Date(Date.now() - ago) }).where(eq(cache.keyPrefix, DOC_REQUEST_PREFIX + memberId));

test("two requests at the same moment take one row, and the eleventh in a day is refused", async () => {
  const w = await team();
  const request = { docId: w.docId, memberId: w.mia.memberId };
  assert.deepEqual((await Promise.all([claimDocRequest(request), claimDocRequest(request)])).sort(), [false, true]);
  const [row] = await rowsOf(w.mia.memberId);
  assert.equal(row!.value, "open");
  assert.ok(Math.abs(row!.expiresAt!.getTime() - Date.now() - 14 * DAY) < 60_000, "kept for 14 days");
  const more = await Promise.all(Array.from({ length: 12 }, () => claimDocRequest({ docId: randomUUID(), memberId: w.mia.memberId })));
  assert.equal(more.filter(Boolean).length, 9);
  assert.equal(await claimDocRequest({ docId: w.docId, memberId: w.ben.memberId }), true, "the limit is for each person");
  for (const { cacheKey } of await rowsOf(w.mia.memberId)) await age(w.mia.memberId, cacheKey, 12 * DAY);
  assert.equal(await claimDocRequest({ docId: randomUUID(), memberId: w.mia.memberId }), true, "a new day starts from zero");
});

test("a declined request stays declined until it expires, and nobody is let in", async () => {
  const w = await team();
  const request = { docId: w.docId, memberId: w.mia.memberId };
  await claimDocRequest(request);
  const { expiresAt } = (await rowsOf(w.mia.memberId))[0]!;
  assert.deepEqual(await decideDocRequest(w.ada, request, "decline", "web").then(({ state, tell }) => [state, tell]), ["declined", undefined]);
  assert.deepEqual((await rowsOf(w.mia.memberId))[0]!.expiresAt, expiresAt, "an answer does not move the end");
  assert.equal((await decideDocRequest(w.ada, request, "allow", "web")).state, "declined", "the first answer counts");
  assert.deepEqual(await w.readers(), []);
  assert.equal(await claimDocRequest(request), false);
  await age(w.mia.memberId, w.docId, -1_000);
  assert.equal((await readDocRequest(w.ada, request))!.state, "ended");
  assert.equal(await claimDocRequest(request), true);
});

test("Allow adds this one reader, who can ask again after losing the access", async t => {
  const events = captureProductEvents(t);
  const w = await team();
  await updateDoc(w.ada, w.docId, { sharedMemberIds: [w.ben.memberId] });
  const request = { docId: w.docId, memberId: w.mia.memberId };
  await claimDocRequest(request);
  const { email, name } = (await db.query.user.findFirst({ where: { id: w.mia.userId } }))!;
  assert.deepEqual(await readDocRequest(w.ada, request), { state: "open", title: "Q3 plan", name: name || email, email });
  const allowed = await decideDocRequest(w.ada, request, "allow", "slack");
  assert.deepEqual([allowed.state, allowed.tell, allowed.created], ["allowed", true, true]);
  assert.deepEqual(await w.readers(), [w.ben.memberId, w.mia.memberId].sort());
  assert.equal((await readDocRequest(w.ada, request))!.state, "allowed");
  assert.equal(await readDocRequest(w.mia, request), null, "a reader does not manage the Doc");
  const sent = await events.next();
  assert.deepEqual([sent.event, sent.distinct_id], ["waka_doc_access_request_changed", w.ada.userId]);
  assert.deepEqual(ownProperties(sent), { action: "allowed", surface: "slack", recipient: "creator", source: "agent", org_id: w.organizationId, product: "waka" });
  const again = await decideDocRequest(w.ada, request, "allow", "slack");
  assert.deepEqual([again.state, again.tell], ["allowed", undefined], "a second press tells nobody again");
  await events.none();

  await updateDoc(w.ada, w.docId, { sharedMemberIds: [w.ben.memberId] });
  assert.equal((await readDocRequest(w.ada, request))!.state, "ended", "a card never claims access that is gone");
  assert.equal(await claimDocRequest(request), false, "the answer is too fresh to tell it from one that is still being saved");
  await answeredAgo(w.mia.memberId, 3 * 60_000);
  assert.equal(await claimDocRequest(request), true);
});

test("asking again while Allow is being saved does not open the request for a second answer", async () => {
  const w = await team();
  const request = { docId: w.docId, memberId: w.mia.memberId };
  await claimDocRequest(request);
  const { saving } = await db.transaction(async tx => {
    // Nobody can share the Doc while this lock is held.
    await tx.select({ id: tables.doc.id }).from(tables.doc).where(eq(tables.doc.id, w.docId)).for("update");
    const running = decideDocRequest(w.ada, request, "allow", "web");
    while ((await rowsOf(w.mia.memberId))[0]!.value !== "allowed") await sleep(10);
    assert.equal(await claimDocRequest(request), false);
    assert.notEqual((await decideDocRequest(w.omar, request, "decline", "slack")).state, "declined");
    return { saving: running };
  });
  assert.equal((await saving).state, "allowed");
  assert.equal((await readDocRequest(w.omar, request))!.state, "allowed");
  assert.deepEqual(await w.readers(), [w.mia.memberId]);
});

test("two people allowed at the same moment both get in", async () => {
  const w = await team();
  const requests = [w.mia, w.ben].map(({ memberId }) => ({ docId: w.docId, memberId }));
  await Promise.all(requests.map(claimDocRequest));
  const answers = await Promise.all([decideDocRequest(w.ada, requests[0]!, "allow", "web"), decideDocRequest(w.omar, requests[1]!, "allow", "teams")]);
  assert.deepEqual(answers.map(({ state }) => state), ["allowed", "allowed"]);
  assert.deepEqual(await w.readers(), requests.map(({ memberId }) => memberId).sort());
});

test("Allow and Don't allow at the same moment have one outcome", async () => {
  const w = await team();
  for (const { memberId, userId } of [w.mia, w.ben, w.kim]) {
    const request = { docId: w.docId, memberId };
    await claimDocRequest(request);
    await Promise.all([decideDocRequest(w.ada, request, "allow", "web"), decideDocRequest(w.omar, request, "decline", "slack")]);
    const { state } = (await readDocRequest(w.ada, request))!;
    assert.equal(state, await canOpenDoc(w.docId, userId) ? "allowed" : "declined");
  }
});

test("an answer to someone who can open the Doc by now neither narrows it nor takes the access away", async () => {
  const w = await team();
  const [mia, ben] = [w.mia, w.ben].map(({ memberId }) => ({ docId: w.docId, memberId }));
  await Promise.all([claimDocRequest(mia!), claimDocRequest(ben!)]);
  await updateDoc(w.ada, w.docId, { visibility: "team" });
  const allowed = await decideDocRequest(w.ada, mia!, "allow", "web");
  assert.deepEqual([allowed.state, allowed.tell], ["allowed", true]);
  assert.equal((await db.query.doc.findFirst({ where: { id: w.docId } }))!.visibility, "team");
  await updateDoc(w.ada, w.docId, { visibility: "specific", sharedMemberIds: [w.ben.memberId] });
  assert.equal((await decideDocRequest(w.ada, ben!, "decline", "web")).state, "allowed");
  assert.deepEqual(await w.readers(), [w.ben.memberId]);
});

test("someone who may not share the Doc changes nothing", async () => {
  const w = await team();
  const request = { docId: w.docId, memberId: w.mia.memberId };
  await claimDocRequest(request);
  await updateDoc(w.ada, w.docId, { sharedMemberIds: [w.ben.memberId] });
  const elsewhere = await makeTestOrg();
  orgs.push(elsewhere);
  const outsider = await w.join("admin", elsewhere);
  const gone = await w.join("admin");
  await db.delete(tables.member).where(eq(tables.member.id, gone.memberId));
  // Ben can read the Doc. The others are not told that it exists.
  assert.equal((await decideDocRequest(w.ben, request, "allow", "slack")).state, "forbidden");
  for (const actor of [w.kim, w.mia, outsider, gone, { ...outsider, organizationId: w.organizationId }]) {
    assert.deepEqual(await decideDocRequest(actor, request, "allow", "slack"), { state: "ended" });
    assert.equal(await readDocRequest(actor, request), null);
  }
  assert.equal((await readDocRequest(w.ada, request))!.state, "open");
  assert.deepEqual(await w.readers(), [w.ben.memberId]);
});

test("a request of someone who left has ended, whoever answers", async () => {
  const w = await team();
  const request = { docId: w.docId, memberId: w.mia.memberId };
  await claimDocRequest(request);
  await db.delete(tables.member).where(eq(tables.member.id, w.mia.memberId));
  assert.equal((await readDocRequest(w.ada, request))!.state, "ended");
  const { state, tell } = await decideDocRequest(w.ada, request, "allow", "web");
  assert.deepEqual([state, tell], ["ended", undefined]);
  assert.deepEqual(await w.readers(), []);
});

test("live data is not shared from a card, and Allow finishes once the person was added under Share", async () => {
  const w = await team();
  for (const [ownerMemberId, state] of [[null, "live"], [w.ada.memberId, "owner"]] as const) {
    const [account] = await db.insert(tables.connection).values({
      organizationId: w.organizationId, provider: "crm", remoteUserId: randomUUID(), accountLabel: state, ownerMemberId,
    }).returning();
    const data: LiveData = [{
      name: "orders", memberId: w.ada.memberId, connectionId: account!.id, customApiId: null, mcpServerId: null, operation: "crm.list", input: {},
      selection: { rows: "", fields: ["id"] }, refreshMinutes: 60,
    }];
    const { docId, versionId } = await w.publish("Board", data);
    const request = { docId, memberId: w.mia.memberId };
    await claimDocRequest(request);
    assert.equal((await decideDocRequest(w.omar, request, "allow", "slack")).state, state);
    assert.equal((await readDocRequest(w.omar, request))!.state, "open");
    assert.deepEqual(await w.readers(docId), []);
    const sharedMemberIds = [w.mia.memberId];
    await updateDoc(w.ada, docId, { sharedMemberIds, confirmData: await docDataConfirmation(versionId, data, "specific", sharedMemberIds) });
    const done = await decideDocRequest(w.omar, request, "allow", "slack");
    assert.deepEqual([done.state, done.tell], ["allowed", true]);
  }
});
