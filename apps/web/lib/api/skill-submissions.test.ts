import { LocalDirBlobStore, ObjectFileSystem, db, tables } from "@waka/db";
import { and, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { GET as exportRoute } from "../../app/api/orgs/[orgId]/skill-submissions/[id]/export/route";
import { GET as detailRoute } from "../../app/api/orgs/[orgId]/skill-submissions/[id]/route";
import { GET as mineRoute } from "../../app/api/orgs/[orgId]/skill-submissions/mine/route";
import { GET as listRoute } from "../../app/api/orgs/[orgId]/skill-submissions/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { decideSkillSubmission, findPersonalData, myPendingFiles, pendingSkillSubmissions, skillSubmissionDetail, skillSubmissionZip, submitSkillDraft } from "./skill-submissions";
import { decisionProblem, replacedSkill, SKILL_REVIEW_COPY } from "../skill-review-copy";
import { readSkillUpload } from "./skill-upload";
import { SKILL_WRITE_MS } from "./skills-api";

const orgId = randomUUID();
const otherOrg = randomUUID();
const [ada, lin, grace, outsider] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
const admin = (userId: string = ada) => ({ organizationId: orgId, userId, role: "admin" });
type Actor = { organizationId: string; userId: string; role: string };
const member = { organizationId: orgId, userId: lin, role: "member" };
let dir = "";
let blobs: LocalDirBlobStore;
let team: ObjectFileSystem;

const skillMd = (name: string, body: string) => `---\nname: ${name}\ndescription: How we write the ${name}.\n---\n\n${body}\n`;
async function draft(name: string, body: string, extra: Record<string, string> = {}) {
  const read = await readSkillUpload({
    files: Object.entries({ "SKILL.md": skillMd(name, body), ...extra }).map(([path, text]) => ({ path, size: text.length, read: async () => Buffer.from(text) })),
  });
  assert.ok(read.ok);
  return read.upload;
}
const submit = async (name: string, body: string, extra?: Record<string, string>) => submitSkillDraft(member, "slack", await draft(name, body, extra), blobs);
const submission = (id: string) => db.query.skillSubmission.findFirst({ where: { id } });
const frozen = async (id: string) => await blobs.get(`${orgId}/meta/skill-submissions/${id}.zip`) !== null;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "waka-skill-submissions-"));
  blobs = new LocalDirBlobStore(dir);
  team = new ObjectFileSystem({ scope: { kind: "org", organizationId: orgId }, blobs });
  await db.insert(tables.user).values(([[ada, "Ada"], [lin, "Lin"], [grace, "Grace"], [outsider, "Olive"]] as const).map(([id, name]) => ({ id, name, email: `${id}@example.com`, emailVerified: true })));
  await db.insert(tables.organization).values([orgId, otherOrg].map(id => ({ id, name: "Team", slug: id })));
  await db.insert(tables.member).values([
    { id: randomUUID(), organizationId: orgId, userId: ada, role: "admin" }, { id: randomUUID(), organizationId: orgId, userId: grace, role: "admin" },
    { id: randomUUID(), organizationId: orgId, userId: lin, role: "member" }, { id: randomUUID(), organizationId: otherOrg, userId: outsider, role: "admin" },
    { id: randomUUID(), organizationId: otherOrg, userId: lin, role: "member" },
  ]);
});
after(async () => {
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, otherOrg]));
  await db.delete(tables.user).where(inArray(tables.user.id, [ada, lin, grace, outsider]));
  await rm(dir, { recursive: true, force: true });
});

describe("skill submissions", () => {
  it("shows admins the frozen draft, publishes exactly that and deletes the copy", async t => {
    const events = captureProductEvents(t);
    const { id } = await submit("weekly-report", "Ask Li at li.lei@acme.co first.", { "scripts/report.py": "print('hi')\n" });
    assert.deepEqual((await pendingSkillSubmissions(orgId)).map(({ name, submittedBy, status }) => ({ name, submittedBy, status })), [{ name: "weekly-report", submittedBy: "Lin", status: "pending" }]);
    const detail = await skillSubmissionDetail(admin(), id, blobs);
    assert.equal(detail?.content?.instructions, skillMd("weekly-report", "Ask Li at li.lei@acme.co first."));
    assert.deepEqual(detail.content.scripts, ["scripts/report.py"]);
    assert.deepEqual(detail.content.personalData, [{ path: "SKILL.md", line: 6, kind: "email", masked: "li…@acme.co" }]);
    assert.equal(detail.content.changes, null);
    assert.equal((await skillSubmissionZip(orgId, id, blobs))?.filename, "weekly-report.zip");
    assert.equal(await skillSubmissionDetail({ organizationId: otherOrg, userId: outsider, role: "admin" }, id, blobs), null);

    const result = await decideSkillSubmission(admin(), id, { action: "publish", revision: detail.content.revision }, "slack", blobs);
    assert.ok(result.ok);
    assert.equal(result.submission.decidedBy, "Ada");
    assert.equal(await team.readFile("/skills/weekly-report/scripts/report.py"), "print('hi')\n");
    assert.equal(await frozen(id), false);
    assert.equal((await skillSubmissionDetail(admin(), id, blobs))?.content, null);
    for (const [action, surface] of [["submitted", "chat"], ["published", "slack"]]) {
      const { event, properties } = await events.next();
      assert.deepEqual([event, properties.action, properties.surface], ["waka_skill_submission_changed", action, surface]);
      assert.ok(!JSON.stringify(properties).includes("weekly-report"));
    }
    await events.none();
  });

  it("lets only one of two simultaneous decisions count", async t => {
    const events = captureProductEvents(t);
    const { id } = await submit("refunds", "Check the order.");
    const results = await Promise.all([
      decideSkillSubmission(admin(), id, { action: "publish", revision: "" }, "web", blobs),
      decideSkillSubmission(admin(grace), id, { action: "return", reason: "Add the limit." }, "teams", blobs),
    ]);
    assert.deepEqual(results.map(result => result.ok).sort(), [false, true]);
    const lost = results.find(result => !result.ok)!;
    assert.ok(!lost.ok && lost.error === "already_decided");
    const row = await submission(id);
    assert.equal(lost.submission?.status, row?.status);
    assert.equal(await team.exists("/skills/refunds"), row?.status === "published");
    assert.equal((await events.next()).properties.action, "submitted");
    const counted = await events.next();
    assert.equal(counted.distinct_id, row?.decidedByUserId);
    assert.deepEqual(ownProperties(counted), { action: row?.status, surface: row?.status === "published" ? "web" : "teams", source: row?.status === "published" ? "web" : "agent", org_id: orgId, product: "waka" });
    await events.none();
  });

  it("counts each team on its own and works with analytics off or failing", async t => {
    const events = captureProductEvents(t, () => new Response(null, { status: 500 }));
    const elsewhere = { organizationId: otherOrg, userId: outsider, role: "admin" };
    const other = await submitSkillDraft(elsewhere, "web", await draft("notes", "Theirs."), blobs);
    const sent = await events.next();
    assert.deepEqual([sent.distinct_id, sent.properties.org_id], [outsider, otherOrg]);
    process.env.POSTHOG_KEY = "";
    assert.ok((await decideSkillSubmission(elsewhere, other.id, { action: "return", reason: "Later." }, "web", blobs)).ok);
    assert.equal((await submission(other.id))?.status, "returned");
  });

  it("limits the Skills preview to my pending copies in this team, without reviewer data", async t => {
    const saved = { WAKA_LOCAL_BLOB_DIR: process.env.WAKA_LOCAL_BLOB_DIR, WAKA_FLAG_PLUGIN_PREVIEW: process.env.WAKA_FLAG_PLUGIN_PREVIEW };
    t.after(() => {
      setSessionResolverForTests();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    process.env.WAKA_LOCAL_BLOB_DIR = dir;
    const mine = await submit("weekly-report", "New draft", { "references/notes.md": "My notes." });
    const theirs = await submitSkillDraft(admin(), "web", await draft("weekly-report", "Different draft"), blobs);
    const elsewhere = await submitSkillDraft({ ...member, organizationId: otherOrg }, "web", await draft("weekly-report", "Other team"), blobs);
    const read = (id?: string, userId = lin) => {
      setSessionResolverForTests(async () => userId);
      return mineRoute(new Request("http://localhost/" + (id ? "?id=" + id : "")), { params: Promise.resolve({ orgId }) });
    };
    process.env.WAKA_FLAG_PLUGIN_PREVIEW = "0";
    assert.equal((await read()).status, 404);
    assert.equal((await read(mine.id)).status, 404);
    process.env.WAKA_FLAG_PLUGIN_PREVIEW = orgId;
    assert.equal((await read(mine.id, outsider)).status, 404);
    assert.equal((await read(theirs.id)).status, 404);
    assert.equal((await read(elsewhere.id)).status, 404);
    const list = await read();
    assert.equal(list.headers.get("cache-control"), "private, no-store");
    const { submissions } = await list.json();
    assert.deepEqual(submissions.filter((item: { name: string }) => item.name === "weekly-report"), [
      { id: mine.id, name: "weekly-report", submittedAt: (await submission(mine.id))!.createdAt.toISOString() },
    ]);
    const detail = await read(mine.id);
    assert.equal(detail.headers.get("cache-control"), "private, no-store");
    const md = skillMd("weekly-report", "New draft");
    assert.deepEqual(await detail.json(), { files: [
      { path: "SKILL.md", text: md, size: md.length },
      { path: "references/notes.md", text: "My notes.", size: 9 },
    ] });
    const replacement = await submit("weekly-report", "Next draft");
    assert.equal((await read(mine.id)).status, 404);
    assert.equal((await read(replacement.id)).status, 200);
    assert.ok((await decideSkillSubmission(admin(), replacement.id, { action: "return", reason: "Please update." }, "web", blobs)).ok);
    assert.equal((await read(replacement.id)).status, 404);
    const final = await submit("shipping-boxes", "Ready");
    const detailForAdmin = await skillSubmissionDetail(admin(), final.id, blobs);
    assert.ok((await decideSkillSubmission(admin(), final.id, {
      action: "publish", revision: detailForAdmin!.content!.revision,
    }, "web", blobs)).ok);
    assert.equal((await read(final.id)).status, 404);
  });

  it("discards a frozen read if the draft was replaced while its files were loading", async t => {
    const { id } = await submit("receipts", "Original");
    const get = blobs.get.bind(blobs);
    t.mock.method(blobs, "get", async (path: string) => {
      const bytes = await get(path);
      if (path.endsWith(id + ".zip")) await submit("receipts", "Replacement");
      return bytes;
    });
    assert.equal(await myPendingFiles(member, id, blobs), null);
  });

  it("keeps the team review queue, comparisons and downloads admin-only", async t => {
    const saved = process.env.WAKA_LOCAL_BLOB_DIR;
    process.env.WAKA_LOCAL_BLOB_DIR = dir;
    t.after(() => {
      setSessionResolverForTests();
      if (saved === undefined) delete process.env.WAKA_LOCAL_BLOB_DIR;
      else process.env.WAKA_LOCAL_BLOB_DIR = saved;
    });
    const { id } = await submit("handover", "Name the next owner.");
    const read = async (userId: string, organizationId = orgId) => {
      setSessionResolverForTests(async () => userId);
      const request = new Request("http://localhost/"), params = Promise.resolve({ orgId: organizationId, id });
      return Promise.all([listRoute(request, { params }), detailRoute(request, { params }), exportRoute(request, { params })]);
    };
    assert.deepEqual((await read(lin)).map(response => response.status), [403, 403, 403]);
    assert.deepEqual((await read(outsider, otherOrg)).map(response => response.status), [200, 404, 404]);
    const [list, detail, zip] = await read(ada);
    assert.ok((await list.json()).submissions.some((item: { id: string }) => item.id === id));
    assert.equal((await detail.json()).content.instructions, skillMd("handover", "Name the next owner."));
    assert.equal(zip.headers.get("content-disposition"), 'attachment; filename="handover.zip"');
    for (const response of [list, detail, zip]) assert.match(response.headers.get("cache-control") ?? "", /private, no-store/);
  });

  it("asks again when the team's skill changed after the review", async () => {
    await team.mkdir("/skills/onboarding", { recursive: true });
    // Written on Windows: only the line that differs is a change.
    await team.writeFile("/skills/onboarding/SKILL.md", skillMd("onboarding", "Old step.").replaceAll("\n", "\r\n"));
    const { id } = await submit("onboarding", "New step.", { "references/list.md": "One\n" });
    const seen = (await skillSubmissionDetail(admin(), id, blobs))!.content!;
    assert.deepEqual(seen.changes, [
      { path: "SKILL.md", change: "changed", lines: ["- Old step.", "+ New step."] }, { path: "references/list.md", change: "added", lines: [] },
    ]);
    await team.writeFile("/skills/onboarding/SKILL.md", skillMd("onboarding", "Edited by Grace."));
    const stale = await decideSkillSubmission(admin(), id, { action: "publish", revision: seen.revision }, "web", blobs);
    assert.ok(!stale.ok && stale.error === "skill_changed" && stale.submission?.status === "pending");
    assert.match(await team.readFile("/skills/onboarding/SKILL.md"), /Edited by Grace/);
    const { revision } = (await skillSubmissionDetail(admin(), id, blobs))!.content!;
    assert.ok((await decideSkillSubmission(admin(), id, { action: "publish", revision }, "web", blobs)).ok);
    assert.match(await team.readFile("/skills/onboarding/SKILL.md"), /New step/);
  });

  it("says that a draft takes the place of a skill Setall provides, and what blocks publishing", async t => {
    const { id } = await submit("xlsx", "Our sheets.");
    const content = (await skillSubmissionDetail(admin(), id, blobs))!.content!;
    assert.deepEqual([content.overridesManaged, content.changes, replacedSkill(content, "xlsx", "en")], [true, null, SKILL_REVIEW_COPY.en.overrides("xlsx")]);
    await team.mkdir("/skills/xlsx", { recursive: true });
    await team.writeFile("/skills/xlsx/SKILL.md", "no frontmatter");
    const { revision } = (await skillSubmissionDetail(admin(), id, blobs))!.content!;
    const blocked = await decideSkillSubmission(admin(), id, { action: "publish", revision }, "web", blobs);
    assert.ok(!blocked.ok && blocked.error === "skill_exists" && blocked.submission?.status === "pending");
    assert.equal(decisionProblem(blocked.error, "en"), SKILL_REVIEW_COPY.en.broken);
    await team.rm("/skills/xlsx", { recursive: true });
    // The lock on the draft must hold for as long as the write it waits for can take.
    const timers = t.mock.method(globalThis, "setTimeout");
    assert.ok((await decideSkillSubmission(admin(), id, { action: "publish", revision: "" }, "web", blobs)).ok);
    const limits = timers.mock.calls.map(call => Number(call.arguments[1])).filter(ms => ms > 30_000);
    assert.ok(limits.includes(SKILL_WRITE_MS) && limits[0]! > SKILL_WRITE_MS, String(limits));
  });

  it("replaces the member's own waiting draft and nobody else's", async () => {
    const first = await submit("notes", "One.");
    const other = await submitSkillDraft(admin(grace), "web", await draft("notes", "Grace's."), blobs);
    const second = await submit("notes", "Two.");
    assert.deepEqual(second.replaced, [first.id]);
    assert.equal((await submission(first.id))?.status, "replaced");
    assert.equal((await submission(other.id))?.status, "pending");
    assert.deepEqual(await Promise.all([first.id, other.id, second.id].map(frozen)), [false, true, true]);
    const late = await decideSkillSubmission(admin(), first.id, { action: "publish", revision: "" }, "web", blobs);
    assert.ok(!late.ok && late.error === "already_decided" && late.submission?.status === "replaced");
  });

  it("refuses members, other teams, former admins and a return without a reason", async () => {
    const { id } = await submit("pricing", "Round up.");
    const decide = (actor: Actor, reason = "No") => decideSkillSubmission(actor, id, { action: "return", reason }, "web", blobs);
    const refused = async (actor: Actor, error: string, reason?: string) => {
      const result = await decide(actor, reason);
      assert.ok(!result.ok && result.error === error, JSON.stringify(result));
    };
    await refused({ ...member, role: "admin" }, "forbidden");
    await refused({ organizationId: otherOrg, userId: outsider, role: "admin" }, "not_found");
    await refused(admin(), "reason_invalid", "  ");
    await db.update(tables.member).set({ role: "member" }).where(and(eq(tables.member.userId, grace), eq(tables.member.organizationId, orgId)));
    await refused(admin(grace), "forbidden");
    const returned = await decide(admin(), " Add an example. ");
    assert.ok(returned.ok && returned.submission.returnReason === "Add an example.");
  });

  it("finds personal data without flagging examples, versions or order numbers", () => {
    const found = (text: string) => findPersonalData("a.md", text).map(({ line, masked }) => `${line} ${masked}`);
    assert.deepEqual(found("a@acme.co\n+49 151 2345 6789 or 13800138000"), ["1 …@acme.co", "2 +49…89", "2 138…00"]);
    assert.deepEqual(found("me@example.com x@shop.test\nOrder 2026122413800138000, v1.13800138000, +1, user@host, 2026-12-24, 10.0.415.5550, 550e8400-e29b-41d4-a716-446655440000, 1-415-555, 300 200 3000"), []);
    for (const phone of ["(415) 555-0132", "415-555-0132", "0151 12345678", "(11) 98765-4321", "138 1234 5678", "138-1234-5678", "010-65529988"]) assert.equal(found("Call " + phone + ".").length, 1, phone);
  });
});
