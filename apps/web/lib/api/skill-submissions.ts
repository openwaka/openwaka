import { randomUUID } from "node:crypto";
import { db, SKILL_FILE, tables, transaction, writeZip, type BlobStore } from "@waka/db";
import { and, eq } from "drizzle-orm";

import { captureProductEvent } from "../analytics/product-server";
import { diffLines } from "../line-diff";
import { RETURN_REASON_MAX } from "../skill-review-copy";
import type { OrgActor } from "./org-context";
import { managedSkillNames } from "./managed-skills";
import { isOrgAdminRole } from "./org-role";
import type { PersonalData, SkillSubmissionContent, SkillSubmissionDetail, SkillSubmissionSummary } from "./skill-submission-types";
import { readSkillUpload, zipUploadFiles, type SkillUpload } from "./skill-upload";
import { importSkillForOrg, isTextContent, readTeamSkill, SKILL_WRITE_MS, skillScripts } from "./skills-api";

/**
 * A member's skill draft on its way to the team. The member submits it from chat, every admin can publish or return it, and
 * the first decision counts. The submitted files are a frozen copy: what an admin reads is exactly what gets published.
 */

/** How much file text a detail answer holds. Vercel limits a response to 4.5 MB. */
const TEXT_MAX_BYTES = 2 * 1024 * 1024;

export type SubmissionChannel = typeof tables.skillSubmission.$inferSelect["channel"];
export type SubmissionSurface = "web" | "slack" | "teams" | "chat";

const zipKey = (organizationId: string, id: string) => `${organizationId}/meta/skill-submissions/${id}.zip`;
/** A leftover file is harmless: nothing reads it once the row is decided, and it goes with the team. */
const dropFiles = (blobs: BlobStore, organizationId: string, ids: string[]) =>
  Promise.all(ids.map(id => blobs.delete(zipKey(organizationId, id)).catch(() => console.warn("[skills] Could not delete submitted files"))));

const RESERVED_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i;

function maskEmail(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, Math.min(2, local.length - 1))}…@${domain}`;
}

/** An international number, a Chinese mobile, and the usual local forms: (415) 555-0132, 415-555-0132, 0151 12345678. */
const PHONE = /(?<![\w+])\+\d[\d ().-]{6,18}\d(?!\w)|(?<![\w.-])(?:1[3-9]\d([ -]?)\d{4}\1\d{4}|\(\d{2,5}\) ?\d{3,5}[ -]?\d{4}|[2-9]\d{2}([-.])\d{3}\2\d{4}|0\d{2,4}[ -]\d{6,8})(?![\w-])/g;

/** Email addresses and phone numbers in a draft, so an admin can spot a customer's data left in an example. */
export function findPersonalData(path: string, text: string): PersonalData[] {
  return text.split("\n").flatMap((content, index) => {
    const line = index + 1;
    const emails = [...content.matchAll(/[\w.+-]{1,64}@((?:[a-z\d-]{1,63}\.)+[a-z]{2,24})\b/gi)]
      .filter(([, domain]) => !RESERVED_DOMAIN.test(domain!))
      .map(([email]) => ({ path, line, kind: "email" as const, masked: maskEmail(email) }));
    const phones = [...content.matchAll(PHONE)]
      .map(([phone]) => phone.replace(/[^\d+]/g, ""))
      .filter(phone => phone.length >= 9 && phone.length <= 16)
      .map(phone => ({ path, line, kind: "phone" as const, masked: `${phone.slice(0, 3)}…${phone.slice(-2)}` }));
    return [...emails, ...phones];
  });
}

const textOf = (bytes: Uint8Array) => isTextContent(bytes) ? Buffer.from(bytes).toString("utf8") : null;

/**
 * Group 1 is a character that shows nothing: `Default_Ignorable_Code_Point`, which holds the direction controls too, control
 * characters other than tab and line ends, and the annotation marks. The alternatives before it are the places where text
 * needs one: the flags of England, Scotland and Wales, an emoji's or keycap's style, emoji joined into one, and joiners in
 * Arabic script and the scripts of India and Sri Lanka (U+0900 to U+0DFF). Each allows one character after a visible one,
 * or one fixed flag, never a run.
 */
const HIDDEN = new RegExp([
  String.raw`\p{RGI_Emoji_Tag_Sequence}`,
  String.raw`(?<=\p{ExtPict})[\ufe0e\ufe0f]|\ufe0f(?=\u20e3)`,
  String.raw`(?<=[\p{ExtPict}\p{EMod}\ufe0f])\u200d(?=\p{ExtPict})`,
  String.raw`(?<=[\p{scx=Arab}\u0900-\u0dff])[\u200c\u200d]`,
  String.raw`([[\p{Cc}--[\t\n\r]]\ufff9-\ufffb\p{DI}])`,
].join("|"), "gv");
const markHidden = (text: string) => text.replace(HIDDEN, (match, hidden?: string) => hidden ? "?" : match);

/** A draft file without such characters, and how many it had. A file that is not text stays as it is: it is never shown as if it were. */
export function removeHidden(path: string, bytes: Uint8Array): { bytes: Uint8Array; removed: number } {
  if (!isTextContent(bytes) && path.split("/").pop() !== SKILL_FILE) return { bytes, removed: 0 };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { bytes, removed: 0 };
  }
  // Editors may start a file with a byte order mark.
  const start = text.startsWith("\ufeff") ? 1 : 0;
  let removed = 0;
  let rest = text.slice(start);
  // Removing one can leave a joiner without the character that needed it.
  for (let found = -1; found !== removed;) {
    found = removed;
    rest = rest.replace(HIDDEN, (match, hidden?: string) => hidden ? (removed++, "") : match);
  }
  return removed ? { bytes: Buffer.from(text.slice(0, start) + rest), removed } : { bytes, removed };
}

/** Where a draft holds such a character that Waka does not remove by itself: a file name, or a YAML escape in the description. */
export function hiddenCharacter({ description, files }: SkillUpload): string | null {
  for (const { path } of files) {
    const marked = markHidden(path);
    if (marked !== path) return `the file name ${JSON.stringify(marked)}`;
  }
  return markHidden(description) !== description ? `the description in ${SKILL_FILE}` : null;
}

function previewFiles(files: SkillUpload["files"], texts = new Map(files.map(file => [file.path, textOf(file.bytes)]))) {
  let room = TEXT_MAX_BYTES;
  return files.map(({ path, bytes }) => {
    const text = texts.get(path) ?? null;
    const shown = text !== null && bytes.byteLength <= room;
    if (shown) room -= bytes.byteLength;
    return { path, size: bytes.byteLength, text: shown ? text : null };
  });
}

/** Everything an admin decides on: the text, the scripts, personal data left in it, and what it would change. */
export async function describeSkillDraft(actor: OrgActor, upload: SkillUpload, blobs: BlobStore): Promise<SkillSubmissionContent> {
  const current = await readTeamSkill(actor, upload.name, blobs);
  const texts = new Map(upload.files.map(file => [file.path, textOf(file.bytes)]));
  const before = new Map(current.files.map(file => [file.path, file.bytes]));
  const changes: NonNullable<SkillSubmissionContent["changes"]> = [];
  for (const path of [...new Set([...before.keys(), ...texts.keys()])].sort()) {
    const was = before.get(path);
    const next = upload.files.find(file => file.path === path)?.bytes;
    if (was && next && Buffer.compare(was, next) === 0) continue;
    const [from, to] = [was ? textOf(was) : "", next ? textOf(next) : ""];
    changes.push({ path, change: !was ? "added" : next ? "changed" : "removed", lines: was && next && from !== null && to !== null ? diffLines(from, to) : [] });
  }
  return {
    revision: current.revision,
    instructions: texts.get(SKILL_FILE) ?? "",
    files: previewFiles(upload.files, texts),
    scripts: skillScripts(upload.files),
    connectors: upload.connectors,
    personalData: [...texts].flatMap(([path, text]) => text === null ? [] : findPersonalData(path, text)),
    changes: current.files.length ? changes : null,
    staysOff: !current.enabled,
    overridesManaged: managedSkillNames.includes(upload.name),
  };
}

const person = { columns: { name: true, email: true } } as const;
const withPeople = { createdBy: person, decidedBy: person } as const;
type Row = typeof tables.skillSubmission.$inferSelect & Record<"createdBy" | "decidedBy", { name: string; email: string } | null>;
// A line break in a name could pose as another line of a card.
const nameOf = (user: Row["createdBy"]) => user ? user.name.replace(/\s+/g, " ").trim() || user.email : null;

function summary(row: Row): SkillSubmissionSummary {
  return {
    id: row.id, name: row.name, description: row.description, status: row.status, submittedBy: nameOf(row.createdBy),
    submittedAt: row.createdAt.toISOString(), decidedBy: nameOf(row.decidedBy), returnReason: row.returnReason,
  };
}

async function readUpload(organizationId: string, id: string, blobs: BlobStore): Promise<SkillUpload | null> {
  const bytes = await blobs.get(zipKey(organizationId, id));
  if (!bytes) return null;
  const read = await readSkillUpload({ files: zipUploadFiles(bytes) });
  return read.ok ? read.upload : null;
}

/** Freezes the draft for the admins. A newer draft of the same skill by the same member replaces the one still waiting. */
export async function submitSkillDraft(actor: OrgActor, channel: SubmissionChannel, upload: SkillUpload, blobs: BlobStore) {
  const { organizationId, userId } = actor;
  const id = randomUUID();
  const table = tables.skillSubmission;
  await blobs.put(zipKey(organizationId, id), writeZip(upload.files));
  let replaced: string[];
  try {
    replaced = await transaction(async tx => {
      const older = await tx.update(table).set({ status: "replaced" }).where(and(
        eq(table.organizationId, organizationId), eq(table.createdByUserId, userId), eq(table.name, upload.name), eq(table.status, "pending"),
      )).returning({ id: table.id });
      await tx.insert(table).values({ id, organizationId, createdByUserId: userId, channel, name: upload.name, description: upload.description });
      return older.map(row => row.id);
    });
  } catch (error) {
    await dropFiles(blobs, organizationId, [id]);
    throw error;
  }
  await dropFiles(blobs, organizationId, replaced);
  captureProductEvent("waka_skill_submission_changed", { userId, orgId: organizationId, source: "agent" }, { action: "submitted", surface: "chat" });
  return { id, replaced };
}

const myPending = (actor: OrgActor) => ({
  organizationId: actor.organizationId, createdByUserId: actor.userId, status: "pending" as const,
});

export async function myPendingSubmissions(actor: OrgActor) {
  const rows = await db.query.skillSubmission.findMany({
    where: myPending(actor), columns: { id: true, name: true, createdAt: true }, orderBy: { createdAt: "desc", id: "desc" },
  });
  return rows.map(({ id, name, createdAt }) => ({ id, name, submittedAt: createdAt.toISOString() }));
}

/** Only the author's frozen copy. Never read the team's current files or the admin's comparison. */
export async function myPendingFiles(actor: OrgActor, id: string, blobs: BlobStore) {
  const pending = () => db.query.skillSubmission.findFirst({ where: { ...myPending(actor), id }, columns: { id: true } });
  if (!await pending()) return null;
  const upload = await readUpload(actor.organizationId, id, blobs);
  // An admin may have decided, or the author resubmitted, while the files were loading.
  if (!await pending()) return null;
  if (!upload) return { files: null };
  const files = [...upload.files].sort((a, b) => Number(b.path === SKILL_FILE) - Number(a.path === SKILL_FILE));
  return { files: previewFiles(files) };
}

/** The drafts waiting for an admin, oldest first. */
export async function pendingSkillSubmissions(organizationId: string): Promise<SkillSubmissionSummary[]> {
  const rows = await db.query.skillSubmission.findMany({
    where: { organizationId, status: "pending" }, orderBy: { createdAt: "asc", id: "asc" }, with: withPeople,
  });
  return rows.map(summary);
}

export async function skillSubmissionSummary(organizationId: string, id: string) {
  const row = await db.query.skillSubmission.findFirst({ where: { id, organizationId }, with: withPeople });
  return row ? summary(row) : null;
}

export async function skillSubmissionDetail(actor: OrgActor, id: string, blobs: BlobStore): Promise<SkillSubmissionDetail | null> {
  const found = await skillSubmissionSummary(actor.organizationId, id);
  if (!found) return null;
  const upload = found.status === "pending" ? await readUpload(actor.organizationId, id, blobs) : null;
  return { ...found, content: upload && await describeSkillDraft(actor, upload, blobs) };
}

/** The frozen files, for an admin who wants to read them outside Waka. */
export async function skillSubmissionZip(organizationId: string, id: string, blobs: BlobStore) {
  const found = await skillSubmissionSummary(organizationId, id);
  const bytes = found?.status === "pending" ? await blobs.get(zipKey(organizationId, id)) : null;
  return bytes && { filename: `${found!.name}.zip`, bytes };
}

export type SkillDecision = { action: "publish"; revision: string } | { action: "return"; reason: string };
type DecisionFailure = "not_found" | "forbidden" | "already_decided" | "skill_changed" | "skill_exists" | "reason_invalid" | "publish_failed";
export type DecisionResult =
  | { ok: true; submission: SkillSubmissionSummary }
  | { ok: false; error: DecisionFailure; submission?: SkillSubmissionSummary };

/**
 * Publishes or returns a draft. The row stays locked until the skill is written, so a second admin who decides at the same
 * moment waits and then reads who was first. The caller tells the member and updates the other admins' cards.
 */
export async function decideSkillSubmission(
  actor: OrgActor, id: string, decision: SkillDecision, surface: SubmissionSurface, blobs: BlobStore,
): Promise<DecisionResult> {
  const { organizationId, userId } = actor;
  const reason = decision.action === "return" ? decision.reason.trim() : null;
  if (reason !== null && (!reason || reason.length > RETURN_REASON_MAX)) return { ok: false, error: "reason_invalid" };
  const table = tables.skillSubmission;
  const error = await transaction<DecisionFailure | null>(async tx => {
    // The role is read here, not taken from the caller: a card can be older than the admin's role.
    const [member] = await tx.select({ role: tables.member.role }).from(tables.member)
      .where(and(eq(tables.member.organizationId, organizationId), eq(tables.member.userId, userId)));
    if (!isOrgAdminRole(member?.role)) return "forbidden";
    const [row] = await tx.select({ status: table.status }).from(table)
      .where(and(eq(table.id, id), eq(table.organizationId, organizationId))).for("update");
    if (!row) return "not_found";
    if (row.status !== "pending") return "already_decided";
    if (decision.action === "publish") {
      const bytes = await blobs.get(zipKey(organizationId, id));
      if (!bytes) return "publish_failed";
      const saved = await importSkillForOrg(
        actor, { kind: "folder", files: zipUploadFiles(bytes) }, { dryRun: false, overwrite: true, revision: decision.revision }, blobs,
      );
      if (!saved.ok) return saved.error === "skill_changed" || saved.error === "skill_exists" ? saved.error : "publish_failed";
    }
    await tx.update(table).set({
      status: decision.action === "publish" ? "published" : "returned", returnReason: reason, decidedByUserId: userId, decidedAt: new Date(),
    }).where(eq(table.id, id));
    return null;
    // The lock has to outlast the write. Otherwise another admin could return a draft that still goes live.
  }, { timeout: SKILL_WRITE_MS + 60_000 });
  const submission = error === "forbidden" ? null : await skillSubmissionSummary(organizationId, id);
  if (error) return { ok: false, error, ...(submission && { submission }) };
  await dropFiles(blobs, organizationId, [id]);
  captureProductEvent("waka_skill_submission_changed", { userId, orgId: organizationId, source: surface === "web" ? "web" : "agent" }, {
    action: decision.action === "publish" ? "published" : "returned", surface,
  });
  return { ok: true, submission: submission! };
}
