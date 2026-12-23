import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, publishDoc, readDoc, tables, updateDoc } from "@waka/db";
import { dropTestUsers, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { inferApprovalLocale } from "../../lib/approval-copy";
import { LOCALES } from "../../lib/locale";
import { manageDocTool } from "../tools/docs";
import { approvalCard } from "./approval-fixture";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { markExternalSlackTurn } from "./slack-external-review";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
after(() => db.$client.end());

/** A Doc with two versions, its creator and another member. */
async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  const actor = { organizationId: f.orgId, userId: f.userId };
  const blobs = new MemoryBlobStore();
  const file = (text: string) => ({ bytes: Buffer.from(`<html>${text}</html>`), source: Buffer.from(text), assets: [] });
  const { doc } = await publishDoc({ actor, blobs, title: "Launch notes", ...file("First") });
  await publishDoc({ actor, blobs, docId: doc.id, expectedVersion: 1, ...file("Second") });
  const peerId = await makeTestUser(), peerMember = randomUUID();
  t.after(() => dropTestUsers([peerId]));
  await db.insert(tables.member).values({ id: peerMember, organizationId: f.orgId, userId: peerId, role: "member" });
  const web = (userId: string, memberId: string) => {
    const ctx = f.makeContext("CROOM");
    ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", { orgId: f.orgId, userId, memberId });
    return ctx;
  };
  const ctx = web(f.userId, f.memberId), peer = web(peerId, peerMember);
  const tool = manageDocTool(() => blobs);
  const card = (input: Record<string, unknown>, context: unknown = ctx) => approvalCard(tool, { docId: doc.id, ...input }, context);
  const read = () => readDoc({ ...actor, docId: doc.id });
  return { f, actor, blobs, doc, file, peer, peerMember, tool, card, read };
}
const inTurn = (run: () => Promise<void>) => contextStorage.run(new ContextContainer(), run);

test("manage_doc renames a Doc after a card with both titles", async t => {
  const { card, read, doc, tool } = await setup(t);
  assert.equal(tool.availableInSubagents, false);
  await inTurn(async () => {
    const review = card({ action: "rename", title: " Launch  plan ", language: "en" });
    await assert.rejects(review.unapproved, /requires approval/);
    assert.equal(await review.approve(), "Rename this Doc?\nLaunch notes → Launch plan");
    assert.equal((await read()).doc.title, "Launch notes");
    const renamed = await review.execute();
    assert.deepEqual([renamed.ok, renamed.docId, renamed.previousTitle], [true, doc.id, "Launch notes"]);
    assert.equal((await read()).doc.title, renamed.title);
    await assert.rejects(async () => review.execute(), /fresh approval/);
  });
});

test("manage_doc restores an earlier version as the new current one and reports where it was asked", async t => {
  const { card, read, f, doc, actor } = await setup(t);
  await updateDoc(actor, doc.id, { visibility: "public" });
  const events = captureProductEvents(t);
  await inTurn(async () => {
    const review = card({ action: "restore", version: 1, language: "en" });
    assert.equal(await review.approve(), "Restore an earlier version of this Doc?\nLaunch notes\nRestore version · 1\nCurrent version · 2\nThis Doc is public. Anyone with the link will see the change.");
    assert.deepEqual(await review.execute(), { ok: true, docId: doc.id, title: "Launch notes", restoredVersion: 1, version: 3 });
    assert.equal((await read()).currentVersion, 3);
  });
  const sent = await events.next();
  assert.deepEqual([sent.event, sent.distinct_id, ownProperties(sent).source_surface, ownProperties(sent).source], ["waka_doc_version_restored", f.userId, "chat", "agent"]);
  await events.none();
});

test("manage_doc refuses wrong requests, other members and anything that moved since the card", async t => {
  const { card, read, peer, peerMember, actor, doc, blobs, file } = await setup(t);
  await inTurn(async () => {
    for (const [input, reason] of [
      [{ action: "rename" }, /new title/], [{ action: "rename", title: "A", version: 1 }, /new title/], [{ action: "rename", title: "Launch notes" }, /already has this title/],
      [{ action: "restore" }, /version number/], [{ action: "restore", version: 2 }, /already the current/], [{ action: "restore", version: 9 }, /latest version is 2/],
      [{ action: "rename", title: "A", docId: randomUUID() }, /could not be found/], [{ action: "rename", title: "x".repeat(201) }, /./],
      [{ action: "rename", title: "A", visibility: "public" }, /./],
    ] as const) assert.match(await card(input).denial(), reason, JSON.stringify(input));
    assert.match(await card({ action: "rename", title: "Mine" }, peer).denial(), /Only the Doc creator or a workspace admin/);

    const retitled = card({ action: "rename", title: "Plan" });
    await retitled.approve();
    await updateDoc(actor, doc.id, { title: "Moved on" });
    await assert.rejects(async () => retitled.execute(), /changed in the meantime/);
    const restored = card({ action: "restore", version: 1 });
    await restored.approve();
    await publishDoc({ actor, blobs, docId: doc.id, expectedVersion: 2, ...file("Third") });
    await assert.rejects(async () => restored.execute(), /changed in the meantime/);
    const published = card({ action: "restore", version: 1 });
    await published.approve();
    await updateDoc(actor, doc.id, { visibility: "public" });
    await assert.rejects(async () => published.execute(), /changed in the meantime/);

    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, peerMember));
    const demoted = card({ action: "rename", title: "Admin title" }, peer);
    await demoted.approve();
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, peerMember));
    await assert.rejects(async () => demoted.execute(), /Only the Doc creator or a workspace admin/);
    const { doc: now, currentVersion } = await read();
    assert.deepEqual([now.title, currentVersion], ["Moved on", 3]);
  });
});

test("manage_doc in a group chat cannot see, rename or restore a specific Doc, even for its creator or an admin", async t => {
  const { card, read, f, doc, actor } = await setup(t);
  const group = f.makeContext("CROOM"), direct = f.makeContext("DDM");
  const changes = [{ action: "rename", title: "Changed" }, { action: "restore", version: 1 }];
  await inTurn(async () => {
    // A team Doc made specific after its card was approved is out of reach too.
    for (const change of changes) {
      await updateDoc(actor, doc.id, { visibility: "team" });
      const approved = card(change, group);
      assert.match(await approved.approve(), /Launch notes/);
      await updateDoc(actor, doc.id, { visibility: "specific" });
      await assert.rejects(async () => approved.execute(), /could not be found/);
    }
    for (const role of ["member", "admin"]) {
      await db.update(tables.member).set({ role }).where(eq(tables.member.id, f.memberId));
      for (const change of changes) {
        assert.equal(await card(change, group).denial(), "The Doc or version could not be found in this team.");
        assert.match(await card(change, direct).approve(), /Launch notes/);
      }
    }
  });
  const { doc: now, currentVersion } = await read();
  assert.deepEqual([now.title, now.visibility, currentVersion], ["Launch notes", "specific", 2]);
});

test("manage_doc is refused in scheduled, external and unverified contexts, and its cards cover four languages", async t => {
  const { card, f, read } = await setup(t);
  const input = { action: "rename", title: "Changed" };
  await inTurn(async () => {
    for (const flag of ["external", "guest", "senderGuest", "unavailable"] as const) {
      f.room[flag] = true;
      assert.ok(await card(input, f.makeContext("CROOM")).denial(), flag);
      f.room[flag] = false;
    }
    assert.match(await card(input, (await scheduledToolsContext(f, "web", "personal")).ctx).denial(), /interactive internal team chat/);
    const visited = f.makeContext("CROOM");
    await markExternalSlackTurn(f.orgId, visited.session.id, visited.turn.id, f.userId);
    assert.match(await card(input, visited).denial(), /interactive internal team chat|unavailable/);
    for (const change of [input, { action: "restore", version: 1 }]) {
      const headings = new Set<string>();
      for (const language of LOCALES) {
        const review = card({ ...change, language });
        assert.equal(await review.request(), "user-approval");
        assert.equal(inferApprovalLocale(review.prompt(), language === "en" ? "zh" : "en"), language);
        headings.add(review.prompt().split("\n")[0]!);
      }
      assert.equal(headings.size, LOCALES.length);
    }
  });
  assert.equal((await read()).doc.title, "Launch notes");
});
