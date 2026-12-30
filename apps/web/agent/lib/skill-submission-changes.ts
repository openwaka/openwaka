import { createHash } from "node:crypto";
import { db } from "@waka/db";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { importSkillForOrg } from "../../lib/api/skills-api";
import { isOrgAdminRole } from "../../lib/api/org-role";
import type { SkillSubmissionContent } from "../../lib/api/skill-submission-types";
import {
  describeSkillDraft, hiddenCharacter, pendingSkillSubmissions, removeHidden, skillSubmissionDetail, submitSkillDraft, type SubmissionChannel,
} from "../../lib/api/skill-submissions";
import { readSkillUpload, type SkillUpload, type UploadFile } from "../../lib/api/skill-upload";
import { appBaseURL } from "../../lib/auth/origin";
import type { Locale } from "../../lib/locale";
import { consoleUrl, withOrg } from "../../lib/org-link";
import { decisionProblem, personalDataLine, replacedSkill, RETURN_REASON_MAX, SKILL_REVIEW_COPY, skillSubmissionPath, submitterName } from "../../lib/skill-review-copy";
import { isSkillSubmissionsEnabled } from "../../lib/feature-flags";
import type { Actor, Change, Input, PlanContext } from "../tools/workspace_settings";
import { memberLocale } from "./connector-sign-in";
import { movedToPrivate } from "./private-chat";
import { fitSettingsLines } from "./settings-approval-copy";
import { cut } from "./skill-review-cards";
import { sandboxFilePath } from "./whatsapp-files";
import { shellQuote, workspaceDirectory } from "./workspace";

/** The chat side of team skill submissions: a member hands in a draft, an admin lists, reads and decides. */

const skillReview = () => import("./skill-review");
/** How much of a draft the model reads back, and the most a confirmation shows. A channel with short messages shows less. */
const READ_CHARS = 40_000;
const CARD_CHARS = 2_000;
const CARD_PERSONAL = 10;

function requireAdmin(actor: Actor) {
  if (!isOrgAdminRole(actor.role)) throw new Error("Only a team admin can publish or return a skill. Nothing changed.");
}

/** The regular files of a draft folder. Links are left out: they could point outside it. */
async function draftFiles(path: string, ctx: PlanContext): Promise<UploadFile[]> {
  const sandbox = await ctx.getSandbox();
  const directory = await workspaceDirectory(ctx);
  const team = !!ctx.session.auth.current?.attributes.webAudience;
  const folder = sandboxFilePath(path, directory, team);
  const listed = await sandbox.run({
    command: `test -d ${shellQuote(folder)} && root=$(realpath -e -- ${shellQuote(folder)}) && printf '%s\\0' "$root" && find "$root" -type f -printf '%s %m %P\\0' | head -c 1000000`,
    signal: ctx.abortSignal,
  });
  if (listed.exitCode !== 0) throw new Error("Pass the folder that holds the draft's SKILL.md, inside the session workspace.");
  const [root = "", ...rows] = listed.stdout.split("\0").filter(Boolean);
  sandboxFilePath(root, directory, team);
  return rows.map(row => {
    const [, size = "0", mode = "0", name = ""] = /^(\d+) (\d+) ([\s\S]+)$/.exec(row) ?? [];
    return {
      path: name, size: Number(size), executable: (parseInt(mode, 8) & 0o111) !== 0,
      async read() {
        const stream = await sandbox.readFile({ path: `${root}/${name}`, signal: ctx.abortSignal });
        if (!stream) throw new Error(`${name} could not be read. Nothing was submitted.`);
        return new Uint8Array(await new Response(stream).arrayBuffer());
      },
    };
  });
}

const digest = ({ files }: SkillUpload) => {
  const hash = createHash("sha256");
  for (const { path, bytes, executable } of files) hash.update(JSON.stringify([path, bytes.byteLength, executable])).update(bytes);
  return hash.digest("hex");
};

/** The entries that take at most `max` characters together, and then how many are left out. */
function listed(entries: string[], max: number, locale: Locale, most = Infinity) {
  let used = 0;
  const end = entries.findIndex((entry, index) => index >= most || (used += entry.length) > max);
  return end === -1 ? { shown: entries, cut: false } : { shown: [...entries.slice(0, end), SKILL_REVIEW_COPY[locale].notListed(entries.length - end)], cut: true };
}

const personalLines = ({ shown }: ReturnType<typeof listed>, locale: Locale) =>
  shown.length ? [SKILL_REVIEW_COPY[locale].personal, ...shown.map(item => ({ item }))] : [];
const personalData = (content: SkillSubmissionContent, max: number, locale: Locale) =>
  listed(content.personalData.map(found => personalDataLine(found, locale)), max, locale, CARD_PERSONAL);

const removedLines = (removed: Map<string, number>, max: number, locale: Locale) =>
  removed.size ? [SKILL_REVIEW_COPY[locale].hiddenRemoved, ...listed([...removed].map(([path, count]) => `${path}: ${count}`), max, locale, CARD_PERSONAL).shown.map(item => ({ item }))] : [];

function replacedLine(content: SkillSubmissionContent, name: string, locale: Locale) {
  const line = replacedSkill(content, name, locale);
  return line ? [line] : [];
}

async function readDraft(path: string | undefined, ctx: PlanContext) {
  if (!path) throw new Error("Pass the folder of the draft.");
  const removed = new Map<string, number>();
  const read = await readSkillUpload({ files: (await draftFiles(path, ctx)).map(file => ({
    ...file,
    async read() {
      const clean = removeHidden(file.path, await file.read());
      if (clean.removed) removed.set(file.path, clean.removed);
      return clean.bytes;
    },
  })) });
  if (!read.ok) throw new Error(`The draft cannot be submitted: ${read.reason}.`);
  const { upload } = read;
  const hidden = hiddenCharacter(upload);
  if (hidden) throw new Error(`The draft cannot be submitted: ${hidden} has an invisible or direction-changing character. Remove it and submit again.`);
  return { upload, removed };
}

export async function installSkill(actor: Actor, { path }: Input, ctx: PlanContext): Promise<Change> {
  if (!isOrgAdminRole(actor.role)) throw new Error("Only a team admin can install a skill. Use submit_team_skill to send a draft to the admins instead. Nothing changed.");
  const { upload, removed } = await readDraft(path, ctx);
  const blobs = workspaceBlobStore();
  const content = await describeSkillDraft(actor, upload, blobs);
  // A long list is cut from its end, so the scripts go first. Their count has a line of its own that is never cut.
  const others = upload.files.map(file => file.path).filter(path => !content.scripts.includes(path));
  return {
    heading: "installSkill",
    asks: true,
    lines: (labels, locale, app) => fitSettingsLines("installSkill", locale, app, max => {
      const copy = SKILL_REVIEW_COPY[locale];
      return [
        { label: labels.name, to: upload.name }, { label: copy.purpose, to: cut(upload.description, max).text },
        { label: copy.files, to: listed([...content.scripts.map(path => `${path} (${copy.script})`), ...others], max, locale).shown.join(", ") },
        ...(content.scripts.length ? [copy.scriptCount(content.scripts.length)] : []),
        ...(upload.connectors.length ? [{ label: copy.connectors, to: listed(upload.connectors, max, locale).shown.join(", ") }] : []),
        ...replacedLine(content, upload.name, locale),
        ...personalLines(personalData(content, max, locale), locale),
        ...removedLines(removed, max, locale),
      ];
    }),
    pin: [digest(upload), content.revision, content.staysOff, [...removed]],
    async apply() {
      const result = await importSkillForOrg(actor, { kind: "folder", files: upload.files.map(file => ({
        path: file.path, size: file.bytes.byteLength, executable: file.executable, read: async () => file.bytes,
      })) }, { dryRun: false, overwrite: true, revision: content.revision }, blobs);
      captureProductEvent("waka_skill_import_finished", { userId: actor.userId, orgId: actor.organizationId, source: "agent" }, {
        source_kind: "folder", stage: "import", outcome: result.ok ? "success" : "failure",
        ...(result.ok ? { file_count: result.result.files.length, action: result.result.exists ? "replace" : "create" }
          : { reason: result.status === 409 ? "conflict" : result.status === 413 ? "too_large" : result.status >= 500 ? "storage" : "invalid" }),
      });
      if (!result.ok) throw new Error(`The skill was not installed: ${result.reason ?? result.error}. Request fresh approval.`);
      return { skill: upload.name, enabled: !content.staysOff, ...(removed.size && { invisibleCharactersRemoved: Object.fromEntries(removed) }) };
    },
  };
}

export async function submitSkill(actor: Actor, { path, language }: Input, ctx: PlanContext): Promise<Change> {
  if (isOrgAdminRole(actor.role)) {
    throw new Error("This person is an admin, so nobody has to review it. For an outside skill, use install_team_skill. For a skill written in this chat, show them the skill and, once they agree, write it to /team/skills/<name>/. Nothing was submitted.");
  }
  if (!await isSkillSubmissionsEnabled(actor.organizationId)) {
    throw new Error("Only an admin can add this skill. Tell the user to ask an admin, or offer to save the draft in their private files under /member instead. Nothing was submitted.");
  }
  const { upload, removed } = await readDraft(path, ctx);
  const blobs = workspaceBlobStore();
  const [content, admins] = await Promise.all([
    describeSkillDraft(actor, upload, blobs),
    db.query.member.findMany({
      where: { organizationId: actor.organizationId, role: "admin" }, columns: { id: true }, orderBy: { createdAt: "asc", id: "asc" }, with: { user: { columns: { name: true, email: true } } },
    }),
  ]);
  if (content.changes?.length === 0) throw new Error(`The team already has exactly this ${upload.name} skill. Nothing was submitted.`);
  const names = admins.map(({ user }) => user.name.trim() || user.email);
  const channel = ctx.session.auth.current!.authenticator.replace("waka-", "") as SubmissionChannel;
  return {
    heading: "submitSkill",
    lines: (labels, locale, app) => fitSettingsLines("submitSkill", locale, app, max => [
      { label: labels.name, to: upload.name }, { label: SKILL_REVIEW_COPY[locale].purpose, to: cut(upload.description, max).text },
      { label: SKILL_REVIEW_COPY[locale].files, to: listed(upload.files.map(file => file.path), max, locale).shown.join(", ") },
      ...replacedLine(content, upload.name, locale),
      ...personalLines(personalData(content, max, locale), locale),
      ...removedLines(removed, max, locale),
      { label: labels.sendsTo, to: listed(names, max, locale).shown.join(", ") },
    ]),
    pin: [digest(upload), content.revision, admins.map(admin => admin.id)],
    async apply() {
      const { id, replaced } = await submitSkillDraft(actor, channel, upload, blobs);
      const { announceSkillSubmission, saveSkillOrigin } = await skillReview();
      // Before the admins hear of it, so that a quick decision finds the thread.
      const inThread = channel === "slack" && actor.sharedRoom && !actor.groupDm
        && await saveSkillOrigin(ctx.session.auth, id, language ?? await memberLocale(actor.userId)).catch(() => {
          console.warn("[skills] Could not save the thread a skill was submitted from");
          return false;
        });
      const sentTo = await announceSkillSubmission(actor, id, replaced).catch(() => {
        console.warn("[skills] Could not tell the admins about a submitted skill");
        return null;
      });
      return {
        submission: id, skill: upload.name, status: "waiting for an admin",
        ...(sentTo ? { sentTo } : { note: "The admins could not be told. They find it on the Skills page." }),
        ...(upload.skipped.length && { leftOut: upload.skipped }),
        ...(removed.size && { invisibleCharactersRemoved: Object.fromEntries(removed) }),
        next: `Setall tells this person the decision ${inThread ? "privately and leaves a short note about it in this thread" : "in their private chat"}. The team cannot use the skill before that.`,
      };
    },
  };
}

function requirePrivate(actor: Actor) {
  if (actor.sharedRoom) throw new Error(movedToPrivate("Submitted skills are read in full and decided in a direct chat with Setall or on the Skills page.",
    actor.privateChatUrl, consoleUrl("/skills", actor.organizationId)));
}

const page = (submission: { id: string; name: string }, organizationId: string) => {
  const base = appBaseURL()?.replace(/\/+$/, "");
  return base && { page: base + withOrg(skillSubmissionPath(submission), organizationId) };
};

/** An admin's waiting drafts and everyone's own recent ones, or one draft in full.
 *  Shared rooms omit draft descriptions and return reasons so unpublished text and private feedback stay out of the room. */
export async function listSkillSubmissions(actor: Actor, { submission }: Input) {
  const { organizationId, userId, sharedRoom } = actor;
  const isAdmin = isOrgAdminRole(actor.role);
  if (submission) {
    requireAdmin(actor);
    requirePrivate(actor);
    const draft = await skillSubmissionDetail(actor, submission, workspaceBlobStore());
    if (!draft) throw new Error("No submitted skill has that ID. Check list_skill_submissions.");
    let room = READ_CHARS;
    const files = draft.content?.files.map(({ path, size, text }) => {
      if (text === null || text.length > room) return { path, size, note: "Not shown here. The Skills page has it." };
      room -= text.length;
      return { path, size, text };
    });
    const { content, ...rest } = draft;
    return { ...rest, ...page(draft, organizationId), ...(content && { files, scripts: content.scripts, connectors: content.connectors, personalData: content.personalData, changes: content.changes }) };
  }
  const [waiting, mine] = await Promise.all([
    isAdmin ? pendingSkillSubmissions(organizationId) : null,
    db.query.skillSubmission.findMany({
      where: { organizationId, createdByUserId: userId }, columns: { id: true, name: true, status: true, returnReason: true, createdAt: true }, orderBy: { createdAt: "desc" }, limit: 10,
    }),
  ]);
  return {
    ...(waiting && {
      waitingForAdmin: waiting.map(item => ({
        submission: item.id, skill: item.name, ...(!sharedRoom && { description: item.description }),
        submittedBy: item.submittedBy, submittedAt: item.submittedAt, ...page(item, organizationId),
      })),
    }),
    submittedByThisPerson: mine.map(({ id, name, createdAt, returnReason, status }) => ({
      submission: id, skill: name, status, ...(!sharedRoom && { returnReason }), submittedAt: createdAt.toISOString(),
    })),
    ...(sharedRoom && {
      note: movedToPrivate("Shared rooms show only submission names, status and links. Read full drafts, return reasons or decide in a direct chat with Setall or on the Skills page.",
        actor.privateChatUrl, consoleUrl("/skills", organizationId)),
    }),
  };
}

export async function reviewSkill(actor: Actor, { submission, decision, reason }: Input): Promise<Change> {
  requireAdmin(actor);
  requirePrivate(actor);
  if (!submission || !decision) throw new Error("Pass the submission's ID and whether to publish or return it.");
  const text = reason?.trim() ?? "";
  if (decision === "return" && (!text || text.length > RETURN_REASON_MAX)) throw new Error(`Returning a skill needs a reason of at most ${RETURN_REASON_MAX} characters. Ask the admin for it.`);
  const draft = await skillSubmissionDetail(actor, submission, workspaceBlobStore());
  if (!draft) throw new Error("No submitted skill has that ID. Check list_skill_submissions.");
  const { content } = draft;
  if (!content) throw new Error(draft.status === "pending" ? "The submitted files could not be read. Nothing changed." : `This draft is already ${draft.status}. Nothing changed.`);
  const publish = decision === "publish";
  return {
    heading: publish ? "publishSkill" : "returnSkill",
    // A colleague wrote it, and the card is where the admin reads it.
    asks: publish,
    lines: (labels, locale, app) => {
      const copy = SKILL_REVIEW_COPY[locale];
      const title = [{ label: labels.name, to: draft.name }, { to: copy.settledTitle(submitterName(draft, locale)) }];
      if (!publish) return [...title, { label: copy.reason, to: text }];
      return fitSettingsLines("publishSkill", locale, app, max => {
        const purpose = cut(draft.description, max);
        const personal = personalData(content, max, locale);
        const files = listed(content.files.map(file => file.path), max, locale);
        const body = cut(content.instructions, Math.min(max, CARD_CHARS));
        return [
          ...title, { label: copy.purpose, to: purpose.text },
          ...replacedLine(content, draft.name, locale),
          ...personalLines(personal, locale),
          { label: copy.files, to: files.shown.join(", ") },
          { label: copy.content, to: body.text },
          ...([purpose, personal, files, body].some(part => part.cut) || content.files.length > 1 ? [copy.cut, ...Object.values(page(draft, actor.organizationId) || {})] : []),
        ];
      });
    },
    pin: [draft.id, content.revision, decision, text],
    async apply() {
      const tasks: Promise<unknown>[] = [];
      const { decideSkill } = await skillReview();
      const result = await decideSkill(actor, draft.id, publish ? { action: "publish", revision: content.revision } : { action: "return", reason: text }, "chat", task => tasks.push(task));
      await Promise.all(tasks);
      if (!result.ok) throw new Error(result.error === "already_decided" ? `Another admin already ${result.submission?.status} it. Nothing changed.` : `${decisionProblem(result.error, "en")} The skill was not ${publish ? "published" : "returned"}.`);
      return { skill: draft.name, status: result.submission.status, note: `Setall told the person who submitted it.${publish ? " If an \`organization\` memory entry says otherwise than this skill and you have the tool to remove it, point it out and ask whether to delete it." : ""}` };
    },
  };
}
