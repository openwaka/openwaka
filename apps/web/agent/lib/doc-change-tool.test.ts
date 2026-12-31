import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, listDocAccessMembers, publishDoc, readDoc, tables, updateDoc, type DocVisibility } from "@waka/db";
import { dropTestUsers, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { LOCALES } from "../../lib/locale";
import { manageDocTool } from "../tools/docs";
import { approvalCard } from "./approval-fixture";
import { reasonCopy } from "./connector-approval-copy";
import { scriptedDecisions } from "./decision-fixture";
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
    await assert.rejects(review.unapproved, /fresh approval/);
    assert.equal(await review.approve(), "Rename this Doc?\nLaunch notes → Launch plan");
    assert.equal((await read()).doc.title, "Launch notes");
    const renamed = await review.execute();
    assert.deepEqual([renamed.ok, renamed.docId, renamed.previousTitle], [true, doc.id, "Launch notes"]);
    assert.equal((await read()).doc.title, renamed.title);
    await assert.rejects(async () => review.execute(), /fresh approval/);
  });
});

test("a Doc is renamed or shared in the team when asked, and a card confirms a restore or a change for readers outside", async t => {
  const { f, actor, card, read, doc, peer } = await setup(t);
  const { say, model, states } = scriptedDecisions(t, f.userId);
  say("Rename the launch notes to Launch plan");
  await inTurn(async () => {
    const rename = card({ action: "rename", title: "Launch plan" });
    await assert.rejects(rename.unapproved, /fresh approval/, "nothing runs before it was reviewed");
    assert.equal(await rename.request(), "approved");
    assert.match(states[0]!, /Action: manage_doc\.rename\n[^]*Input: \{"from":"Launch notes","to":"Launch plan"\}/);
    await updateDoc(actor, doc.id, { title: "Renamed meanwhile" });
    await assert.rejects(rename.unapproved, /changed in the meantime/);
    const again = card({ action: "rename", title: "Launch plan" });
    assert.equal(await again.request(), "approved");
    assert.equal((await again.unapproved()).ok, true);
    assert.equal((await read()).doc.title, "Launch plan");
    await assert.rejects(again.unapproved, /fresh approval/, "a decision is used once");

    const week = card({ action: "rename", title: "Launch week" });
    assert.equal(await week.request(), "approved");
    assert.equal((await week.unapproved()).ok, true);

    model.asked = 0.64;
    const extra = card({ action: "make_private", language: "en" });
    assert.equal(await extra.request(), "user-approval");
    assert.ok(extra.prompt().endsWith("\n\n" + reasonCopy.unrequested.en));
    await assert.rejects(extra.unapproved, /fresh approval/);
    model.asked = 1;
    assert.equal(await card({ action: "make_private" }).request(), "approved");
    assert.match(states.at(-1)!, /Action: manage_doc\.make_private\n[^]*Input: \{"doc":"Launch week","openToNow":"Everyone in the team"\}/);
    await updateDoc(actor, doc.id, { visibility: "specific" });
    const share = card({ action: "share_team" });
    assert.equal(await share.request(), "approved");
    assert.match(states.at(-1)!, /Action: manage_doc\.share_team\n[^]*Input: \{"doc":"Launch week","giveAccessTo":"Everyone in the team"\}/);
    assert.equal((await share.unapproved()).ok, true);
    const asked = states.length;
    for (const input of [{ action: "make_public" }, { action: "restore", version: 1 }]) assert.equal(await card(input).request(), "user-approval", input.action);
    await updateDoc(actor, doc.id, { visibility: "public" });
    for (const input of [{ action: "rename", title: "Seen by readers outside" }, { action: "make_private" }, { action: "turn_off_public_link" }]) {
      assert.equal(await card(input).request(), "user-approval", input.action);
    }
    assert.equal(states.length, asked, "code decides these without the model");
    assert.equal((await card({ action: "rename", title: "Mine" }, peer).request() as unknown as { type: string }).type, "denied");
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

/** Named teammates for the sharing tests, and who the Doc is shared with now. */
async function team(t: TestContext, { f, actor, doc, peer, peerMember, card }: Awaited<ReturnType<typeof setup>>) {
  const add = async (name: string, role = "member") => {
    const userId = await makeTestUser(), id = randomUUID(), email = `${id}@example.test`;
    t.after(() => dropTestUsers([userId]));
    await db.update(tables.user).set({ name, email }).where(eq(tables.user.id, userId));
    await db.insert(tables.member).values({ id, organizationId: f.orgId, userId, role });
    return { id, email, label: `${name} (${email})` };
  };
  const people = { ann: await add("Ann Lee"), bo: await add("Bo Ito"), boss: await add("Kim Boss", "admin") };
  const access = async () => {
    const { visibility } = (await readDoc({ ...actor, docId: doc.id })).doc;
    return [visibility, (await listDocAccessMembers(actor, doc.id)).map(row => row.memberId).sort()];
  };
  const change = async (input: Record<string, unknown>) => {
    const review = card({ language: "en", ...input });
    const text = await review.approve();
    return { text, result: await review.execute() };
  };
  return { ...people, access, change, peer, peerMember };
}
const NOW = "The creator, workspace admins";

test("manage_doc limits who can open a Doc, with the people before and after on the card", async t => {
  const f = await setup(t), { doc, card, actor } = f, { ann, bo, boss, access, change } = await team(t, f);
  const events = captureProductEvents(t);
  await inTurn(async () => {
    const limit = card({ action: "share_only_with", people: [ann.email.toUpperCase(), "kim boss"], language: "en" });
    await assert.rejects(limit.unapproved, /fresh approval/);
    assert.equal(await limit.approve(), `Change who can open this Doc?\nLaunch notes\nNow · Everyone in the team\nAfter · ${NOW}, ${ann.label}`);
    assert.deepEqual(await access(), ["team", []], "nothing changes before the approved call runs");
    assert.deepEqual(await limit.execute(), {
      ok: true, docId: doc.id, title: "Launch notes", visibility: "specific", sharedWith: [ann.label], alwaysHaveAccess: [boss.label],
    });
    assert.deepEqual(await access(), ["specific", [ann.id]]);
    const sent = await events.next(), { from_scope, to_scope, actor_role, source } = ownProperties(sent);
    assert.deepEqual([sent.event, from_scope, to_scope, actor_role, source], ["waka_doc_visibility_changed", "team", "specific", "member", "agent"]);

    const added = await change({ action: "add_people", people: ["Bo Ito"] });
    assert.equal(added.text.split("\n").slice(2).join("\n"), `Now · ${NOW}, ${ann.label}\nAfter · ${NOW}, ${ann.label}, ${bo.label}`);
    assert.deepEqual(await access(), ["specific", [ann.id, bo.id].sort()]);
    const removed = await change({ action: "remove_people", people: [ann.email] });
    assert.match(removed.text, new RegExp(`After · ${NOW}, Bo Ito \\([^,]*$`));
    assert.deepEqual(await access(), ["specific", [bo.id]]);
    assert.equal((await change({ action: "make_private" })).result.visibility, "private");
    assert.deepEqual(await access(), ["specific", []]);
    await events.none();

    await updateDoc(actor, doc.id, { visibility: "public" });
    const off = await change({ action: "turn_off_public_link" });
    assert.equal(off.text, "Change who can open this Doc?\nLaunch notes\nNow · Anyone with the link\nAfter · Everyone in the team\n" +
      "The link stops working for people outside the team. Downloaded copies cannot be recalled.");
    assert.deepEqual([off.result.visibility, await access()], ["team", ["team", []]]);
    await updateDoc(actor, doc.id, { visibility: "public" });
    assert.match((await change({ action: "make_private" })).text, /Now · Anyone with the link\nAfter · The creator, workspace admins\nThe link stops working/);
    assert.deepEqual(await access(), ["specific", []]);
  });
});

test("manage_doc refuses unclear people, needless changes, other members and an outdated sharing card", async t => {
  const f = await setup(t), { card, actor, doc, peer, peerMember } = f, { ann, bo, boss, access } = await team(t, f);
  const set = (visibility: DocVisibility, sharedMemberIds?: string[]) => updateDoc(actor, doc.id, { visibility, sharedMemberIds });
  const denied = async (cases: readonly (readonly [Record<string, unknown>, RegExp])[]) => {
    for (const [input, reason] of cases) assert.match(await card(input).denial(), reason, JSON.stringify(input));
  };
  await inTurn(async () => {
    await denied([
      [{ action: "add_people" }, /people for share_only_with/], [{ action: "make_private", people: ["Ann Lee"] }, /people for share_only_with/],
      [{ action: "rename", title: "A", people: ["Ann Lee"] }, /people for share_only_with/], [{ action: "share_only_with", people: [] }, /Invalid tool arguments/],
      [{ action: "add_people", people: ["Ann Lee"] }, /Everyone in the team can already open this Doc.*share_only_with/],
      [{ action: "turn_off_public_link" }, /no public link/], [{ action: "share_only_with", people: ["Ann"] }, /No active teammate/],
      [{ action: "share_only_with", people: ["outsider@example.test"] }, /No active teammate/],
      [{ action: "make_private", visibility: "public" }, /Invalid tool arguments/],
    ]);
    await db.update(tables.user).set({ name: "Ann Lee" }).where(eq(tables.user.email, bo.email));
    await denied([[{ action: "share_only_with", people: ["Ann Lee"] }, /Ambiguous teammate/]]);
    await set("specific", [ann.id]);
    await denied([
      [{ action: "remove_people", people: [bo.email] }, /not shared with Ann Lee/], [{ action: "remove_people", people: [boss.email] }, /admins can always open it/],
      [{ action: "add_people", people: [boss.email] }, /admins always can. Nothing changed/], [{ action: "share_only_with", people: [ann.email] }, /Nothing changed/],
    ]);
    await set("specific", []);
    await denied([[{ action: "make_private" }, /Nothing changed/]]);
    await set("team");
    assert.match(await card({ action: "make_private" }, peer).denial(), /Only the Doc creator or a workspace admin.*Ask one of them/);

    const add = { action: "add_people", people: [bo.email] };
    await set("specific", [ann.id]);
    for (const [name, meanwhile] of Object.entries({
      "someone was removed": () => set("specific", []), "it was opened to the team": () => set("team"), "it was renamed": () => updateDoc(actor, doc.id, { title: "Plan" }),
    })) {
      await set("specific", [ann.id]);
      const review = card(add);
      await review.approve();
      await meanwhile();
      const before = await access();
      await assert.rejects(async () => review.execute(), /changed in the meantime|share_only_with/, name);
      assert.deepEqual(await access(), before, name);
    }
    await set("specific", [ann.id]);
    const declined = card(add);
    assert.equal(await declined.request(), "user-approval");
    assert.equal((await declined.answer("approve", peer.session.auth.current!)).status, "rejected", "only the requester approves");
    await declined.answer("deny");
    await assert.rejects(async () => declined.execute(), /fresh approval/);

    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, peerMember));
    const demoted = card({ action: "make_private" }, peer);
    await demoted.approve();
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, peerMember));
    await assert.rejects(async () => demoted.execute(), /could not be found|Only the Doc creator/);
    assert.deepEqual(await access(), ["specific", [ann.id]]);
  });
});

test("the write itself refuses a list that changed after it was reviewed", async t => {
  const f = await setup(t), { actor, doc } = f, { ann, bo, access } = await team(t, f);
  await updateDoc(actor, doc.id, { visibility: "specific", sharedMemberIds: [ann.id] });
  const write = (memberIds: string[], visibility: DocVisibility = "specific") =>
    updateDoc(actor, doc.id, { visibility: "specific", sharedMemberIds: [ann.id, bo.id], reviewed: { visibility, memberIds } });
  await assert.rejects(write([]), /version_conflict/);
  await assert.rejects(write([ann.id], "team"), /version_conflict/);
  assert.deepEqual(await access(), ["specific", [ann.id]]);
  await write([ann.id]);
  assert.deepEqual(await access(), ["specific", [ann.id, bo.id].sort()]);
});

test("in a shared room team Docs can toggle public links, while named-reader changes and private Docs stay private", async t => {
  const f = await setup(t), { card, actor, doc } = f, { ann, access } = await team(t, f), group = f.f.makeContext("CROOM");
  const changes = [{ action: "make_private" }, ...["share_only_with", "add_people", "remove_people"].map(action => ({ action, people: [ann.email] }))];
  await inTurn(async () => {
    for (const visibility of ["team", "public", "specific"] as const) {
      await updateDoc(actor, doc.id, { visibility, ...(visibility === "specific" && { sharedMemberIds: [ann.id] }) });
      for (const input of changes) {
        const denial = await card(input, group).denial();
        assert.match(denial, /^Who can open a Doc is only changed in a direct chat with Setall or with Share on its page\. Nothing changed\. .*https:\/\/slack\.com\/app_redirect\?/);
        assert.ok(denial.endsWith("/p/" + doc.id), denial);
      }
    }
    // Restricted Docs remain invisible in shared rooms: share_team/make_public guide to direct chat without revealing existence.
    assert.equal(await card({ action: "turn_off_public_link" }, group).denial(), "The Doc or version could not be found in this team.");
    for (const action of ["make_public", "share_team"] as const) {
      const restrictedDenial = await card({ action }, group).denial();
      assert.match(restrictedDenial, /^No team Doc with this ID was found here\. If it is restricted to specific people, change who can open it in a direct chat with Setall or with Share on its page\. Nothing changed\. .*https:\/\/slack\.com\/app_redirect\?/);
      assert.ok(restrictedDenial.endsWith("/p/" + doc.id), restrictedDenial);
      const missingDenial = await approvalCard(manageDocTool(() => f.blobs), { action, docId: "missing-doc-id", language: "en" }, group).denial();
      assert.equal(missingDenial.replace("missing-doc-id", doc.id), restrictedDenial, "restricted and nonexistent Docs return the exact same message");
    }

    await updateDoc(actor, doc.id, { visibility: "team" });
    const pub = card({ action: "make_public", language: "en" }, group);
    assert.match(await pub.approve(), /Now · Everyone in the team\nAfter · Anyone with the link/);
    await pub.execute();
    assert.deepEqual(await access(), ["public", []]);

    const off = card({ action: "turn_off_public_link", language: "en" }, group);
    assert.match(await off.approve(), /Now · Anyone with the link\nAfter · Everyone in the team/);
    await off.execute();
    assert.deepEqual(await access(), ["team", []]);

    await updateDoc(actor, doc.id, { visibility: "public" });
    const backToTeam = card({ action: "share_team", language: "en" }, group);
    assert.match(await backToTeam.approve(), /Now · Anyone with the link\nAfter · Everyone in the team/);
    await backToTeam.execute();
    assert.deepEqual(await access(), ["team", []]);

    assert.match(await card({ action: "make_private" }, f.f.makeContext("DDM")).approve(), /After · /, "a Slack DM is a direct chat");

    for (const flag of ["external", "guest", "senderGuest", "unavailable"] as const) {
      f.f.room[flag] = true;
      assert.ok(await card({ action: "turn_off_public_link" }, f.f.makeContext("CROOM")).denial(), flag);
      assert.ok(await card({ action: "make_public" }, f.f.makeContext("CROOM")).denial(), flag);
      f.f.room[flag] = false;
    }
    assert.match(await card({ action: "make_private" }, (await scheduledToolsContext(f.f, "web", "personal")).ctx).denial(), /interactive internal team chat/);
  });
});

test("sharing cards use the requester's language", async t => {
  const f = await setup(t), { card, actor, doc } = f, { ann } = await team(t, f);
  await updateDoc(actor, doc.id, { visibility: "public" });
  await inTurn(async () => {
    const cards = new Set<string>();
    for (const language of LOCALES) {
      const text = await card({ action: "share_only_with", people: [ann.email], language }).approve();
      assert.equal(inferApprovalLocale(text, language === "en" ? "zh" : "en"), language);
      assert.ok(text.includes(ann.label));
      for (const line of text.replaceAll(ann.label, "").split("\n").filter(line => line !== "Launch notes")) cards.add(line);
    }
    assert.equal(cards.size, LOCALES.length * 4, "every line is translated");
  });
});

test("only a manager can approve wider access to the reviewed version", async t => {
  const f = await setup(t), { actor, doc, blobs, file, card, peer } = f;
  const { access, change } = await team(t, f);
  await inTurn(async () => {
    const input = { action: "make_public", language: "en" };
    assert.match(await card(input, peer).denial(), /creator/);
    const stale = card(input);
    assert.match(await stale.approve(), /read and download.*future versions/);
    await publishDoc({ actor, blobs, docId: doc.id, expectedVersion: 2, ...file("Third") });
    await assert.rejects(stale.execute(), /fresh approval/);
    await change({ action: "make_private" });
    assert.match(await card({ action: "share_team", language: "en" }, f.f.makeContext("CROOM")).denial(), /No team Doc with this ID was found here.*direct chat/);
    assert.match((await change({ action: "share_team" })).text, /signed-in team members/);
    assert.deepEqual(await access(), ["team", []]);
    const roomPublic = card(input, f.f.makeContext("CROOM"));
    assert.match(await roomPublic.approve(), /read and download.*future versions/);
    await roomPublic.execute();
    assert.deepEqual(await access(), ["public", []]);
    assert.match(await card(input).denial(), /already/);
  });
});
