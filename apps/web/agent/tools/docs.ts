import { captureProductEvent } from "../../lib/analytics/product-server";
import { assertGroundedDocLinks, safeSessionCalls } from "../lib/research-grounding";
import { rejectedApproval } from "../lib/product-events";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import {
  DOC_ATTACHMENT_MAX_BYTES,
  DOC_MAX_ATTACHMENTS,
  DOC_SOURCE_MAX_BYTES,
  DocError,
  applyDocReview,
  deletePrefixObjects,
  db,
  docDataConfirmation,
  docDataFingerprint,
  docDataSources,
  docKind,
  isValidDocAttachmentName,
  listDocs,
  listDocAccessMembers,
  parseWebThreadId,
  publishDoc,
  readDoc,
  readDocHtml,
  readDocCarryForwardAttachments,
  readDocSource,
  sha256Hex,
  teamDocPublisher,
  updateDoc,
  validateDocAttachmentBytes,
  type BlobStore,
  type DocAttachment,
  type DocDataSource,
  type DocVisibility,
} from "@waka/db";
import { defineState } from "eve/context";
import type { CallObservation } from "eve/events";
import type { SandboxSession } from "eve/sandbox";
import { defineDynamic, defineTool, type ToolContext } from "eve/tools";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { captureDocDataChange, docDataAccounts, docLiveData } from "../../lib/api/doc-data";
import { exportDocPdf } from "../../lib/api/doc-pdf";
import { unpackSite } from "../../lib/api/site-source";
import { deleteDocSafely } from "../../lib/api/sites";
import { SiteError } from "../../lib/api/site-hosting";
import { docVersionParam, manageDoc, restoreDocVersion } from "../../lib/api/docs-api";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { docsPublicOrigin, docUrl } from "../../lib/docs-origin";
import { authBaseURL } from "../../lib/auth/origin";
import { isPlaceholderEmail, PLACEHOLDER_EMAIL_DOMAINS } from "../../lib/auth/placeholder-email";
import { detectDocLocale, renderDocMarkdown } from "../../lib/docs-renderer/isolated";
import { LOCALES, type Locale } from "../../lib/locale";
import { sendTelegramDocument } from "../../lib/telegram-bot";
import { chatAudience, requireScheduledSlackAudience, requireTeamAudience, slackNeedsReview, teamAudience, turnChatAudience } from "../lib/chat-audience";
import { settingsActor } from "../lib/verified-chat";
import { memberLocale } from "../lib/connector-sign-in";
import { docPdfDelivery } from "../lib/doc-export";
import { checkDocData, docDataInput, docDataLines, docDataSchema, requireDocDataNames, resolveDocData } from "../lib/doc-live-data";
import { isGoalWake } from "../lib/goal-auth";
import { TEAM_AUDIENCE, webGoalRoom } from "../lib/web-conversation";
import { reminderChatOf } from "../lib/identity";
import { movedToPrivate, privateChatUrl } from "../lib/private-chat";
import { claimReview, reviewedApproval } from "../lib/reviewed-change";
import { SETTINGS_LABELS, settingsPrompt, type Line } from "../lib/settings-approval-copy";
import { hasSlackReview, stageSlackDoc } from "../lib/slack-external-review";
import { currentTelegramLink } from "../lib/telegram-auth";
import { slackGuestPublisher } from "../lib/slack-doc-owner";
import { sameInteractiveRequester, type MemberAuth, isSlackGuest, memberScope, needsUserApproval, parseToolInput, requireMember, WRITE_UNKNOWN } from "../lib/tool-support";
import { verifyScheduledRun } from "../lib/whatsapp-auth";
import { CHAT_FILE_LIMIT, sandboxFilePath } from "../lib/whatsapp-files";
import { shellQuote, workspaceDirectory } from "../lib/workspace";

const PUBLISH_DOC_DESCRIPTION =
  "Publish one source as a new Doc or update an existing Doc. Do not publish for feedback or review alone. " +
  "External Slack requesters can create Docs and update only their own in this channel. " +
  "For sign-in or data people enter and keep, load site-with-login and use publish_site when available, and keep using html here for read-only dashboards. " +
  "A Doc with live data is called a Site. When someone asks for a site, dashboard, tracker or page that should stay current with a connected app, API or MCP server, publish html with data instead of writing the values into the page. " +
  "Use html or htmlPath (.html/.htm) for interactive dashboards and filters. Supply a complete self-contained HTML document with inline CSS, JS, SVG or Canvas only. No forms, frames, external resources or network requests, and with live data no <link>, <object> or <embed>, also not from script. " +
  "HTML Docs come with a built-in light UI kit. Wrap the page in .waka-doc and prefer its classes over custom resets, card CSS or loud solid badges: .waka-header, .waka-grid with .cols-2/.cols-3/.cols-4, .waka-card (.waka-card-header, .waka-card-title), .waka-kpi (.waka-kpi-value, .waka-kpi-meta), .waka-toolbar, " +
  ".waka-tabs/.waka-tab (aria-selected), .waka-pills/.waka-pill (aria-pressed), .waka-input, .waka-btn with -primary/-ghost, .waka-badge with -success/-warning/-danger/-info/-neutral and an optional .waka-dot, .waka-table-wrap > .waka-table (.num, th[data-sort]), .waka-bar-row, .waka-progress > .waka-progress-bar and .waka-callout (both take .is-success/.is-warning/.is-danger), .waka-empty. " +
  "Use a plain labeled <select> for dropdowns; it becomes a styled menu and still fires change. Color charts with var(--chart-1) to var(--chart-5) and accents with var(--waka-accent). The kit styles tabs, pills and sortable headers; your script handles their clicks. " +
  "Keep tables readable at phone width (390px) without horizontal scrolling while keeping all columns on desktop: show the item name, primary amounts or metrics, and status directly on phones, folding secondary columns into muted subtext under the name or hiding them only on narrow screens (<=640px) with those details still shown under the name or expandable so no data disappears; keep numbers and units on one line (white-space: nowrap) while allowing long strings like emails to wrap (overflow-wrap: anywhere). " +
  "Page-level filters at the top must update every summary total, callout, caption/explanatory note and table together; place a filter that only affects one table inside that table's header. " +
  "Live data: first run the same read in chat to learn its result and field names, then list it in data. The page calls waka.data(\"name\", ({ rows, updatedAt, stale }) => render(rows)) for each source; the callback runs again after every refresh. updatedAt is null when there is no data to show: draw dashes then, not zeros or an empty result. Each row keeps the selected fields with their nesting (row.owner.name). Aggregate in the page. Every refresh repeats the same input, so do not put today's dates in it: read recent items and filter by date in the page. " +
  "Only free reads that run without asking work, through a team account, team REST API (GET), read-only team MCP tool or, in a direct chat, the person's own account. A new Doc that reads a personal account must be private. The requester confirms the accounts, fields and viewers before anything is published. " +
  "On update omit data to keep the sources (read_doc returns them), pass the complete new list to change them, or [] to remove them. Scheduled runs can update the page but not its sources. " +
  "When using a skill, translate its headings and labels into the language of the user's latest message before publishing. " +
  "For reports pass markdown (inline Markdown body) or markdownPath (workspace .md file path; prefer markdownPath for long documents or edits after read_doc). " +
  "Supports GFM headings, tables, lists, task lists, blockquotes, footnotes, syntax-highlighted fenced code blocks, links, and fenced ```mermaid diagrams and data charts: " +
  "flowcharts (flowchart), sequence (sequenceDiagram), state (stateDiagram-v2), class (classDiagram), ER (erDiagram), Gantt (gantt), mindmap, timeline, " +
  "plus data visualizations including pie charts (pie), bar/line charts (xychart-beta), Sankey flows (sankey-beta), quadrant matrices (quadrantChart), radar (radar-beta), and treemaps (treemap-beta). " +
  "Use Mermaid charts directly in reports and reviews when visualizing proportions, trends, or workflows; quote node labels containing parentheses or punctuation (e.g. A[\"Order (Paid)\"]) and quote non-ASCII x-axis labels in xychart-beta. " +
  "Images may use direct HTTPS URLs or local static PNG/JPEG/WebP files at assets/<ASCII-filename> beside the Markdown (max 32 local images, 10 MiB combined, max 20M pixels each, no animation or symlinks). Source max 2 MiB. " +
  "Companion attachments: whenever a report or Doc has generated supporting files in the workspace (e.g. XLSX workbooks, CSV exports, PDFs, DOCX; max 16 files, 10 MiB combined, unique names, no symlinks), pass them in attachments so readers of the Doc page or shared link can download them directly. Readers see each attachment's name at the top of the page: write it in the Doc's language and say what the file holds, unless the user attached the file or wrote its name. If the Doc mentions the file, use the same name there. " +
  "If the result includes requesterCannotOpenTeamDoc: true, also deliver companion workbooks and data files in chat with send_file() for readers without web console access. " +
  "On update, omit attachments to carry forward the base version's attachments, pass [] to remove all attachments, or pass the exact replacement list, keeping the names read_doc returned for unchanged files. " +
  "Create: pass title (no docId or expectedVersion); default visibility is team, or private in a goal that only its owner can see. Use private for creator and admins, or specific with sharedWith (exact teammate names, emails or IDs). Only create accepts sharing options. " +
  "Update: pass docId and expectedVersion (from read_doc, no title); keeps URL and sharing. Updating a publicly shared Doc waits for the requester's approval. " +
  "Unchanged source, images, and attachments adds no new version. Returns the reader URL, metadata, and any rendering warnings; link to the returned URL in the reply using a standard Markdown link (e.g. [Title](url)).";

const publishInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    html: z.string().min(1).optional(),
    htmlPath: z.string().trim().min(1).max(1000).optional(),
    visibility: z.enum(["team", "specific", "private"]).optional(),
    sharedWith: z.array(z.string().trim().min(1)).optional(),
    markdown: z.string().min(1).optional(),
    markdownPath: z.string().trim().min(1).max(1000).optional(),
    docId: z.string().trim().min(1).max(128).optional(),
    expectedVersion: z.number().int().positive().optional(),
    data: docDataSchema.optional().describe("Live data for an html page: up to 10 reads that Setall repeats every refreshMinutes (default 60) while people look at it."),
    attachments: z
      .array(z.object({
        path: z.string().trim().min(1).max(1000).describe("Workspace path of the file."),
        name: z.string().trim().min(1).max(120).describe(
          "File name readers see and download. If the user attached the file or wrote a file name for it, use that name unchanged. If you, a script or a skill picked the name, write a new one: readable words in the Doc's main language that say what the file holds, with its extension. For a Chinese Doc: 中小企业 AI Agent 帖子明细.csv, not smb-ai-agent-posts.csv. For an English Doc: November ticket counts.csv, not nov-ticket-counts.csv.",
        ),
      }).strict())
      .max(DOC_MAX_ATTACHMENTS)
      .optional()
      .describe(
        "Companion files (e.g. XLSX, CSV, PDF, DOCX) to attach as immutable downloadable snapshots on the Doc page. Whenever publishing a report alongside generated data files, pass them here so web and shared-link readers can download them directly. On update, omit to carry forward the base version's attachments; pass [] to remove all attachments.",
      ),
  })
  .strict();

type PublishArgs = z.output<typeof publishInputSchema>;

type PublicUpdateTarget = {
  docId: string;
  title: string;
  expectedVersion: number;
  markdownPath?: string;
  attachments?: readonly unknown[];
  fallbackLocale: Locale;
};

/** The name readers see: characters a file name cannot hold become "-", repeated dots become one, and the file keeps its own extension. */
export function docAttachmentName(name: string, path: string) {
  const extension = posix.extname(path);
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f/\\<>:"|?*]+/g, "-").trim();
  const full = !extension || clean.toLowerCase().endsWith(extension.toLowerCase()) ? clean : clean + extension;
  return full.replace(/\.{2,}/g, ".");
}

function normalizeUserLocale(value: string | null | undefined): Locale {
  if (value === "zh" || value === "pt-BR" || value === "de") return value;
  return "en";
}

function validatePublishArgs(args: PublishArgs, sharedGoal: boolean): string | null {
  const sources = [args.markdown, args.markdownPath, args.html, args.htmlPath];
  if (sources.filter(value => value !== undefined).length !== 1) {
    return "Provide exactly one of markdown, markdownPath, html or htmlPath.";
  }
  const inline = args.markdown ?? args.html;
  if (inline !== undefined && (!inline.trim() || inline.includes("\0") || Buffer.byteLength(inline) > DOC_SOURCE_MAX_BYTES)) {
    return "Doc source must be nonempty UTF-8 text up to 2 MiB with no NUL bytes.";
  }
  if (args.markdownPath !== undefined && (!/\.md$/i.test(args.markdownPath) || args.markdownPath.includes("\0"))) {
    return "markdownPath must point to a .md file inside the workspace.";
  }
  if (args.htmlPath !== undefined && (!/\.html?$/i.test(args.htmlPath) || args.htmlPath.includes("\0"))) {
    return "htmlPath must point to a .html or .htm file inside the workspace.";
  }
  if (args.data?.length && args.html === undefined && args.htmlPath === undefined) return "Live data needs html or htmlPath.";
  const updating = args.docId !== undefined;
  if (updating && (args.visibility !== undefined || args.sharedWith !== undefined)) {
    return "Updates preserve access. Change who can open the Doc with manage_doc or on its web page.";
  }
  if (!sharedGoal && args.sharedWith?.length && args.visibility !== "specific") {
    return "Use visibility specific with sharedWith. Private Docs have no additional readers.";
  }
  if (updating) {
    if (args.title !== undefined) {
      return "Omit title when updating an existing Doc. Rename it with manage_doc or on the Doc's web page.";
    }
    if (!Number.isSafeInteger(args.expectedVersion) || (args.expectedVersion ?? 0) < 1) {
      return "Provide expectedVersion (the version returned by read_doc) when updating an existing Doc.";
    }
  } else {
    if (!args.title) {
      return "Provide title when creating a new Doc.";
    }
    if (args.expectedVersion !== undefined) {
      return "Omit expectedVersion when creating a new Doc.";
    }
  }
  return null;
}

async function resolveDocReaders(organizationId: string, identifiers: string[]) {
  if (!identifiers.length) return [];
  const members = await db.query.member.findMany({
    where: { organizationId }, columns: { id: true, userId: true },
    with: { user: { columns: { name: true, email: true } } },
  });
  return identifiers.map(value => {
    const key = value.trim().toLowerCase();
    const matches = members.filter(m => m.id === value || m.userId === value ||
      m.user.email.toLowerCase() === key || m.user.name?.trim().toLowerCase() === key);
    if (matches.length !== 1) throw new Error(matches.length
      ? "Ambiguous teammate. Use a unique team email or member ID."
      : "No active teammate matches the supplied name, email or ID.");
    return matches[0]!.id;
  });
}

function sameDocMemberResponder({ request, response }: {
  request: { principal?: MemberAuth["current"] };
  response: { principal: MemberAuth["current"] };
}) {
  if (sameInteractiveRequester(request.principal, response.principal)) {
    return { status: "allowed" as const };
  }
  rejectedApproval(response.principal, "wrong_requester");
  return { status: "rejected" as const, reason: "Only the person who requested this Doc action can answer." };
}

function formatPublicDocUpdatePrompt(target: {
  docId: string;
  title?: string;
  expectedVersion?: number;
  markdownPath?: string;
  attachments?: readonly unknown[];
  fallbackLocale: Locale;
}): string {
  const displayTitle = (target.title ?? target.docId).replace(/\s+/g, " ");
  const locale = inferApprovalLocale(`${target.title ?? ""}\n${target.markdownPath ?? ""}`, target.fallbackLocale);
  const versionTag = target.expectedVersion ? `v${target.expectedVersion}` : undefined;
  const attachmentClause =
    target.attachments === undefined
      ? ""
      : target.attachments.length === 0
        ? locale === "zh"
          ? "，并移除全部附件"
          : locale === "pt-BR"
            ? ", removendo todos os anexos"
            : locale === "de"
              ? ", alle Anhänge werden entfernt"
              : ", removing all attachments"
        : locale === "zh"
          ? `，并附带 ${target.attachments.length} 个附件`
          : locale === "pt-BR"
            ? `, com ${target.attachments.length} anexo(s)`
            : locale === "de"
              ? `, mit ${target.attachments.length === 1 ? "1 Anhang" : `${target.attachments.length} Anhängen`}`
              : `, with ${target.attachments.length} attachment(s)`;

  if (locale === "zh") {
    const basePart = versionTag ? `（基于 ${versionTag}）` : "";
    return [
      `更新公开文档「${displayTitle}」？`,
      `文档 ID：${target.docId}${basePart}${attachmentClause}`,
      "公开链接会立即显示新版本内容；旧版本仍可在网页端恢复。",
    ].join("\n");
  }
  if (locale === "pt-BR") {
    const basePart = versionTag ? ` (a partir da ${versionTag})` : "";
    return [
      `Atualizar o documento público "${displayTitle}"?`,
      `ID: ${target.docId}${basePart}${attachmentClause}`,
      "O link público mostrará a nova versão imediatamente; versões anteriores continuam restauráveis na página.",
    ].join("\n");
  }
  if (locale === "de") {
    const basePart = versionTag ? ` (basierend auf ${versionTag})` : "";
    return [
      `Öffentliches Dokument „${displayTitle}“ aktualisieren?`,
      `Dokument-ID: ${target.docId}${basePart}${attachmentClause}`,
      "Der öffentliche Link zeigt die neue Version sofort an; frühere Versionen lassen sich auf der Seite wiederherstellen.",
    ].join("\n");
  }
  const basePart = versionTag ? ` (from ${versionTag})` : "";
  return [
    `Update public Doc "${displayTitle}"?`,
    `Doc ID: ${target.docId}${basePart}${attachmentClause}`,
    "Anyone with the public link will see the new version immediately; older versions remain restorable on the web page.",
  ].join("\n");
}

function liveDataError({ code }: DocError) {
  if (code === "data_owner_required") return new Error("This Doc shows data from a teammate's personal account. Only that teammate can change its live data or who sees it.");
  if (code === "data_confirmation_required") return new Error("The live data or the people who can see it changed in the meantime. Nothing was published. Request fresh approval.");
  return null;
}

function mapDocError(error: unknown): Error | null {
  if (error instanceof StoredSourceVerificationError) {
    return new Error(
      "The base version's stored source or attachments failed integrity verification, so existing attachments could not be carried forward. Pass an explicit known-good attachments list to publish a recovery version, or pass attachments: [] only to remove all attachments.",
    );
  }
  if (error instanceof DocError) {
    if (error.code === "render_timeout") {
      return new Error("This document is too complex to render. Simplify the Markdown or split it into smaller Docs and try again.");
    }
    if (error.code === "site_publish_required") return new Error("Use publish_site for Sites with sign-in.");
    if (error.code === "unsupported_resources") {
      return new Error("Use HTTPS URLs or local static PNG/JPEG/WebP files at assets/<ASCII-filename> for images in Markdown.");
    }
    if (error.code === "visibility_conflict") {
      return new Error(
        "This Doc's sharing visibility changed to public before publication committed, so no new version was published. Run publish_doc again so public-update approval can run against the current sharing state.",
      );
    }
    if (error.code === "version_conflict") {
      return new Error("This Doc was updated since you read it. Call read_doc for the latest version and reconcile your edits before publishing.");
    }
    if (error.code === "forbidden") {
      return new Error("Only the Doc creator or a workspace admin can update this Doc.");
    }
    const live = liveDataError(error);
    if (live) return live;
    if (error.code === "missing_file") {
      return new Error("A referenced workspace Markdown, image, or attachment file is missing or unreadable. Check the path and retry.");
    }
    return error;
  }
  return null;
}

async function resolveStrictWorkspaceFile(
  sandbox: Pick<SandboxSession, "run">,
  rawPath: string,
  directory: string,
  team: boolean,
  signal?: AbortSignal,
): Promise<string> {
  const resolved = sandboxFilePath(rawPath, directory, team);
  const check = await sandbox.run({
    command: `test ! -L ${shellQuote(resolved)} && test -f ${shellQuote(resolved)} && realpath -e -- ${shellQuote(resolved)}`,
    signal,
  });
  if (check.exitCode !== 0) {
    throw new DocError("missing_file");
  }
  const real = check.stdout.replace(/\n$/, "");
  if (real !== resolved) {
    throw new DocError("invalid_doc");
  }
  return sandboxFilePath(real, directory, team);
}

export async function readBoundedWorkspaceFile(
  sandbox: Pick<SandboxSession, "readFile">,
  filePath: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const stream = await sandbox.readFile({ path: filePath, signal });
  if (!stream) throw new DocError("missing_file");
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) throw new DocError("invalid_doc");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (byteLength === 0) throw new DocError("invalid_doc");
  return Buffer.concat(chunks, byteLength);
}

class StoredSourceVerificationError extends Error {}

/** Only the people of the goal read this conversation, so its new Docs are for them. A goal open to the whole team publishes as elsewhere. */
const namedReaders = (auth: MemberAuth) => {
  const audience = auth.current?.attributes.webAudience;
  return !!audience && audience !== TEAM_AUDIENCE;
};

/** Who can open a new Doc from a shared goal: its people now. The creator needs no grant. Undefined in every other chat. */
async function goalReaders(auth: MemberAuth) {
  const { webAudience, webThreadId } = auth.current?.attributes ?? {};
  if (!webAudience) return;
  const identity = await requireMember(auth);
  const room = await webGoalRoom(identity, String(webThreadId));
  if (room?.share?.id !== auth.current?.attributes.webShare) throw new Error("The goal audience changed.");
  if (room?.team && !namedReaders(auth)) return;
  return room?.memberIds.filter(id => id !== identity.memberId) ?? [];
}

/** A goal only its owner can see keeps a new Doc that way too, unless the call says who may open it. */
async function newDocVisibility({ docId, visibility }: PublishArgs, auth: MemberAuth) {
  const { webThreadId, webAudience } = auth.current?.attributes ?? {};
  if (docId !== undefined || visibility || webAudience || !parseWebThreadId(webThreadId)?.conversation) return visibility;
  const goal = await db.query.reminder.findFirst({
    where: { chat: { platform: "web", channelId: String(webThreadId) }, capMicros: { isNotNull: true } }, columns: { visibility: true, board: true },
  });
  return goal?.visibility === "personal" || (goal?.board as { shareId?: string } | undefined)?.shareId ? "private" : undefined;
}

const limited = (visibility: PublishArgs["visibility"]) => visibility === "specific" || visibility === "private";

async function docActor(session: ToolContext["session"], action: "read" | "create" | "update" | "export" = "read") {
  const current = session.auth.current;
  const attrs = current?.attributes;
  const scheduled = !!attrs?.scheduledOccurrenceId;
  if (isSlackGuest(session.auth)) {
    const { orgId } = await requireMember(session.auth);
    const room = await chatAudience(session.auth);
    if (scheduled) await requireScheduledSlackAudience(session.auth, room);
    if (slackNeedsReview(room, scheduled) || await hasSlackReview(session, session.turn?.id)) throw new DocError("not_found");
    return slackGuestPublisher(session.auth, orgId, action === "create");
  }
  // Interactive Slack can stage a new Doc for review without access to existing Docs.
  if (action === "create" && current?.authenticator === "waka-slack" && !scheduled) {
    const { orgId, userId } = await requireMember(session.auth);
    if (!userId) throw new Error("A current workspace member is required.");
    return { organizationId: orgId, userId };
  }
  const audience = await requireTeamAudience(session.auth);
  const { orgId, userId } = await requireMember(session.auth);
  if ((scheduled && !teamAudience(audience)) ||
      ((audience !== "external" || action !== "read") && await hasSlackReview(session, session.turn?.id))) {
    throw new Error("Team resources are unavailable in this chat.");
  }
  // What a shared goal publishes is for named people, so its creator can update that there too.
  const named = attrs?.webAudience && (action === "create" || action === "update");
  // A web goal's Docs are its owner's, also in checks after the goal opened to the team.
  const goalCheck = current?.authenticator === "waka-web" && isGoalWake(current);
  if (userId && (named || goalCheck || attrs?.scheduledVisibility !== "org")) return { organizationId: orgId, userId, teamOnly: audience !== "direct" && !named };
  if (!scheduled || !attrs) throw new Error("A current workspace member is required.");
  if (action === "create") return teamDocPublisher(orgId);
  const { scheduledReminderId: reminderId, scheduledOccurrenceId: occurrenceId, scheduledSegmentId: segmentId } = attrs;
  if (typeof reminderId !== "string" || typeof occurrenceId !== "string" || typeof segmentId !== "string") {
    throw new Error("The scheduled task is unavailable.");
  }
  return teamDocPublisher(orgId, { reminderId, occurrenceId, segmentId });
}

async function lacksWebLogin(userId?: string | null) {
  if (!userId) return false;
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { email: true } });
  return isPlaceholderEmail(user?.email);
}

export function listDocsTool(origin = authBaseURL()) {
  return defineTool({
    description:
      "Find published Docs in this team by title. Use the permanent document ID for Doc actions because titles are not unique. Rename, restore a version or limit who can open it with manage_doc when available. Open it to more people than named teammates on its web page.",
    inputSchema: z
      .object({
        query: z.string().max(200).optional(),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      })
      .strict(),
    async execute(args, ctx) {
      const reader = await docActor(ctx.session);
      const publicOrigin = docsPublicOrigin();
      const result = await listDocs(reader, args);
      const cannotOpen = result.items.some((doc) => doc.visibility === "team") && await lacksWebLogin(reader.userId);
      return {
        ...(cannotOpen && { requesterCannotOpenTeamDoc: true }),
        items: result.items.map((doc) => ({
          docId: doc.id,
          title: doc.title,
          kind: doc.kind,
          version: doc.version?.number ?? null,
          visibility: doc.visibility,
          url: docUrl(doc.id, { visibility: doc.visibility, primaryOrigin: origin, publicOrigin }),
          canManage: doc.canManage,
        })),
        nextOffset: result.nextOffset,
        total: result.total,
      };
    },
  });
}

export function readDocTool(blobs: () => BlobStore = workspaceBlobStore, origin = authBaseURL()) {
  return defineTool({
    description:
      "For a Site with sign-in this returns a directory of published source files to edit and republish with publish_site. Retrieve a published Doc's exact Markdown or HTML source, local images, and attached files into a unique workspace draft directory. Returns paths and version metadata, never the full body. Use read_file/edit_file for targeted edits, then publish_doc with docId, expectedVersion (the selected version returned here), and the matching markdownPath or htmlPath. For a historical snapshot, read the latest version first and reconcile changes before publishing; currentVersion is informational. Omit version for latest. External Slack guests can reopen only their own Docs in this channel. Use an ID or a full reader link for their own Doc. For other Docs a public link opens only the current published page, read-only.",
    inputSchema: z
      .object({
        docId: z.string().trim().min(1).max(128),
        version: z.number().int().positive().optional(),
      })
      .strict(),
    async execute({ docId, version }, ctx) {
      const reader = await docActor(ctx.session);
      const publicOrigin = docsPublicOrigin();
      let readerLink: URL | undefined;
      if (isSlackGuest(ctx.session.auth) && /^https?:\/\//i.test(docId)) {
        const url = URL.parse(docId);
        const id = url && /^\/p\/([a-z0-9_-]+)\/?$/i.exec(url.pathname)?.[1];
        if (!url || !id || version !== undefined || url.search || url.username || url.password ||
            (url.origin !== new URL(origin).origin && url.origin !== publicOrigin)) throw new DocError("not_found");
        readerLink = url;
        docId = id;
      }
      // A creator returning in another thread usually has a link, not a bare ID.
      const found = await readDocSource({ docId, version, ...reader, blobs: blobs() }).catch(error => {
        if (readerLink && error instanceof DocError && error.code === "not_found") return null;
        throw error;
      });
      if (!found) {
        if (!readerLink) throw new DocError("not_found");
        // For everyone else, the anonymous reader exposes only the current rendered page.
        const page = await readDocHtml({ docId, blobs: blobs() });
        const path = posix.join(await workspaceDirectory(ctx), "drafts", "docs", docId, randomUUID(), "page.html");
        await (await ctx.getSandbox()).writeFiles({ files: [{ path, content: page.bytes }], signal: ctx.abortSignal });
        return { docId, title: page.doc.title, path, untrusted: true, format: "html" as const,
          publicationStatus: "published" as const, visibility: "public" as const, canManage: false, url: readerLink.href,
          sharedWith: undefined, assets: [], attachments: [], publishedAt: page.version.createdAt.toISOString(),
          version: page.version.number, currentVersion: page.currentVersion };
      }
      const directory = await workspaceDirectory(ctx);
      const sandbox = await ctx.getSandbox();
      const draftDir = posix.join(directory, "drafts", "docs", found.doc.id, randomUUID());
      const sourcePath = found.format === "app" ? draftDir : posix.join(draftDir, found.format === "html" ? "source.html" : "source.md");
      const sourceFiles = found.format === "app"
        ? (await unpackSite(found.source)).map(({ path, bytes }) => ({ path: posix.join(draftDir, path), content: bytes }))
        : [{ path: sourcePath, content: found.source }];
      await sandbox.writeFiles({
        files: [
          ...sourceFiles,
          ...found.assets.map((asset) => ({ path: posix.join(draftDir, asset.path), content: asset.bytes })),
          ...found.attachments.map((attachment) => ({ path: posix.join(draftDir, attachment.path), content: attachment.bytes })),
        ],
        signal: ctx.abortSignal,
      });
      const data = await docDataInput(await docDataSources(found.version.id));
      return {
        docId: found.doc.id,
        title: found.doc.title,
        ...(data.length && { data }),
        path: sourcePath,
        ...(found.format === "app" && { untrusted: true }),
        format: found.format,
        sharedWith: found.doc.visibility === "specific" && found.canManage && reader.userId
          ? (await listDocAccessMembers({ organizationId: reader.organizationId, userId: reader.userId }, docId)).map(m => m.email)
          : undefined,
        assets: found.assets.map((asset) => ({ path: posix.join(draftDir, asset.path), size: asset.bytes.byteLength })),
        attachments: found.attachments.map((attachment) => ({
          name: posix.basename(attachment.path),
          path: posix.join(draftDir, attachment.path),
          size: attachment.bytes.byteLength,
        })),
        publicationStatus: "published" as const,
        publishedAt: found.version.createdAt.toISOString(),
        version: found.version.number,
        currentVersion: found.currentVersion,
        visibility: found.doc.visibility,
        canManage: found.canManage,
        ...(found.doc.visibility === "team" && await lacksWebLogin(reader.userId) && { requesterCannotOpenTeamDoc: true }),
        url: docUrl(found.doc.id, { visibility: found.doc.visibility, primaryOrigin: origin, publicOrigin }),
      };
    },
  });
}

/**
 * What a call with `data` would show and to whom. Only new or changed sources and public Docs need an answer, and only an
 * interactive internal chat can give one, so a scheduled run may repeat the sources a Doc already has.
 */
async function planDocData(input: unknown, session: ToolContext["session"]) {
  const args = parseToolInput(publishInputSchema, input);
  const actor = await docActor(session, args.docId ? "update" : "create");
  const found = args.docId ? await readDoc({ ...actor, docId: args.docId }) : null;
  if (found && !found.canManage) throw new DocError("forbidden");
  if (found && found.currentVersion !== args.expectedVersion) throw new DocError("version_conflict");
  if (found?.sourceFormat === "app") throw new DocError("site_publish_required");
  const current = found ? await docDataSources(found.currentVersionId) : [];
  const sources = await resolveDocData(args.data!, session.auth, current);
  if (args.html !== undefined) requireDocDataNames(args.html, sources);
  const changed = docDataFingerprint(sources) !== docDataFingerprint(current);
  if (!changed && found?.doc.visibility !== "public") return { sources, review: null };

  const manager = await managingActor(session, "Changing live data");
  const readers = found ? undefined : await goalReaders(session.auth);
  const visibility: DocVisibility = found?.doc.visibility ?? (readers || limited(await newDocVisibility(args, session.auth)) ? "specific" : "team");
  const memberIds = (found ? (await listDocAccessMembers({ ...manager, teamOnly: actor.teamOnly }, found.doc.id)).map(row => row.memberId)
    : readers ?? await resolveDocReaders(manager.organizationId, args.sharedWith ?? [])).sort();
  const added = sources.filter(source => !current.some(row => docDataFingerprint([row]) === docDataFingerprint([source])));
  const onlyMine = visibility === "specific" && !memberIds.length && (!found || found.doc.createdByUserId === manager.userId);
  if (!onlyMine && (await docDataInput(added)).some(({ source }) => source.scope === "personal")) {
    throw new Error("Live data from a personal account starts private. Publish a new Doc with visibility private. This person can then share it with manage_doc or on its web page, where they confirm what others will see.");
  }
  const title = found?.doc.title ?? args.title!;
  const confirmData = await docDataConfirmation(found?.currentVersionId ?? null, sources, visibility, memberIds);
  return {
    sources,
    review: {
      actor: manager, title, visibility, memberIds, added,
      pin: JSON.stringify([args.docId ?? null, title, confirmData]),
      confirmData,
    },
  };
}

const publishesData = (input: unknown) => (input as { data?: unknown } | undefined)?.data !== undefined;

export function publishDocTool(
  blobs: () => BlobStore = workspaceBlobStore,
  origin = authBaseURL(),
  sessionCalls: readonly Pick<CallObservation, "name" | "input" | "output" | "state">[] = [],
) {
  const publicUpdateTargets = new Map<string, PublicUpdateTarget>();
  const rememberTarget = (key: string, target: PublicUpdateTarget) => {
    if (publicUpdateTargets.size >= 64) {
      const oldest = publicUpdateTargets.keys().next().value;
      if (oldest !== undefined) publicUpdateTargets.delete(oldest);
    }
    publicUpdateTargets.set(key, target);
  };
  const dataApproval = reviewedApproval("doc-data-target", async (toolInput, { session }) => {
    try {
      const { sources, review } = await planDocData(toolInput, session);
      if (!review) return null;
      const { actor, title, visibility, memberIds, added, pin } = review;
      await checkDocData(actor.organizationId, added);
      const locale = inferApprovalLocale(title, await memberLocale(actor.userId));
      const lines = [{ to: title }, ...await docDataLines(sources, { visibility, memberIds }, locale), ...(visibility === "public" ? [SETTINGS_LABELS[locale].publicDoc] : [])];
      return { actor, pin, prompt: settingsPrompt(sources.length ? "liveData" : "updateDoc", lines, locale, session.auth.current!.authenticator) };
    } catch (error) {
      throw mapDocError(error) ?? error;
    }
  });

  return defineTool({
    description: PUBLISH_DOC_DESCRIPTION,
    inputSchema: publishInputSchema,
    approval: {
      async request(call) {
        const { callId, toolInput, session } = call;
        let args: PublishArgs;
        try {
          args = parseToolInput(publishInputSchema, toolInput);
        } catch (error) {
          return { type: "denied", reason: (error as Error).message };
        }
        const validationError = validatePublishArgs(args, namedReaders(session.auth));
        if (validationError) {
          return { type: "denied", reason: validationError };
        }
        if (args.data) return dataApproval.request(call);
        if (args.docId === undefined) {
          return "not-applicable";
        }
        try {
          const actor = await docActor(session, "update");
          const { doc, canManage, currentVersion, sourceFormat } = await readDoc({ ...actor, docId: args.docId });
          if (sourceFormat === "app") return { type: "denied", reason: "Use publish_site for Sites with sign-in." };
          const asked = needsUserApproval(session.auth);
          if (doc.visibility === "public" && asked !== "user-approval") return asked;
          if (!canManage) {
            return { type: "denied", reason: "Only the document creator or a workspace admin can update this document." };
          }
          if (currentVersion !== args.expectedVersion) {
            return {
              type: "denied",
              reason: "This document has a newer version. Read the latest version with read_doc and reconcile your edits before publishing.",
            };
          }
          if (doc.visibility !== "public") {
            return "not-applicable";
          }
          const { userId } = actor;
          const user = userId ? await db.query.user
            .findFirst({ where: { id: userId }, columns: { locale: true } })
            .catch(() => null) : null;
          const target: PublicUpdateTarget = {
            docId: doc.id,
            title: doc.title,
            expectedVersion: args.expectedVersion!,
            markdownPath: args.markdownPath ?? args.htmlPath,
            attachments: args.attachments,
            fallbackLocale: normalizeUserLocale(user?.locale),
          };
          if (callId) rememberTarget(callId, target);
          rememberTarget(doc.id, target);
          return asked;
        } catch (error) {
          return { type: "denied", reason: (error as Error).message };
        }
      },
      response: ctx => publishesData(ctx.request.toolInput) ? dataApproval.response(ctx) : sameDocMemberResponder(ctx),
      prompt({ callId, input }) {
        if (publishesData(input)) return dataApproval.prompt({ callId });
        const target = (callId ? publicUpdateTargets.get(callId) : undefined) ?? (input.docId ? publicUpdateTargets.get(input.docId) : undefined);
        return formatPublicDocUpdatePrompt({
          docId: target?.docId ?? input.docId ?? "doc",
          title: target?.title,
          expectedVersion: target?.expectedVersion ?? input.expectedVersion,
          markdownPath: target?.markdownPath ?? input.markdownPath ?? input.htmlPath,
          attachments: target?.attachments ?? input.attachments,
          fallbackLocale: target?.fallbackLocale ?? "en",
        });
      },
    },
    async execute(args, ctx) {
      const { auth, id: sessionId, turn } = ctx.session;
      const current = auth.current;
      const updating = args.docId !== undefined;
      const scheduled = !!current?.attributes.scheduledOccurrenceId;
      const interactiveSlack = current?.authenticator === "waka-slack" && !scheduled;

      const actor = await docActor(ctx.session, updating ? "update" : "create");
      if (args.docId && isSlackGuest(auth)) await readDoc({ ...actor, docId: args.docId });
      const readers = updating ? undefined : await goalReaders(auth);
      const { organizationId: orgId, userId } = actor;

      const room = !updating && interactiveSlack ? await chatAudience(auth) : undefined;
      const review = room &&
        (slackNeedsReview(room) || (await hasSlackReview(ctx.session, turn?.id)));
      if (review && (!sessionId || !turn?.id || !userId)) {
        throw new Error("Slack turn is unavailable.");
      }

      const validationError = validatePublishArgs(args, !!readers);
      if (validationError) throw new Error(validationError);

      const live = args.data && await planDocData(args, ctx.session).catch(error => { throw mapDocError(error) ?? error; });
      if (live?.review) (await claimReview("doc-data-target", live.review.actor, ctx))(live.review.pin);

      const restricted = !!readers || limited(await newDocVisibility(args, auth));
      if (restricted && (!userId || review || (room && (!room.teamAllowed || !teamAudience(room.audience))))) {
        throw new Error("Specific Docs require an internal member chat.");
      }
      const sharedMemberIds = restricted ? readers ?? await resolveDocReaders(orgId, args.sharedWith ?? []) : undefined;
      const publicOrigin = docsPublicOrigin();
      const store = blobs();

      let cachedWorkspace: { directory: string; team: boolean; sandbox: SandboxSession } | undefined;
      const getWorkspace = async () => {
        if (!cachedWorkspace) {
          if (typeof ctx.getSandbox !== "function") {
            throw new DocError("unsupported_resources");
          }
          const directory = await workspaceDirectory(ctx);
          const sandbox = await ctx.getSandbox();
          cachedWorkspace = { directory, team: !!ctx.session.auth.current?.attributes.webAudience, sandbox };
        }
        return cachedWorkspace;
      };

      // Pre-write phase: resolve workspace inputs, carry-forward attachments, and render HTML.
      // Errors here never mutated storage and must surface directly rather than as WRITE_UNKNOWN.
      const sourceFormat = args.html !== undefined || args.htmlPath !== undefined ? "html" : "markdown";
      let expectedVisibility: DocVisibility | undefined;
      let source: string;
      let attachments: DocAttachment[] = [];
      let targetDocId: string;
      let needsChatFiles: boolean;
      let bytes: Buffer;
      let assets: Awaited<ReturnType<typeof renderDocMarkdown>>["assets"];
      let warnings: string[];
      try {
        let assetBaseDir: string | undefined;
        const path = args.markdownPath ?? args.htmlPath;
        if (path !== undefined) {
          const { directory, team, sandbox } = await getWorkspace();
          const resolvedSource = await resolveStrictWorkspaceFile(sandbox, path, directory, team, ctx.abortSignal);
          const rawSource = await readBoundedWorkspaceFile(sandbox, resolvedSource, DOC_SOURCE_MAX_BYTES, ctx.abortSignal);
          try {
            source = new TextDecoder("utf-8", { fatal: true }).decode(rawSource);
          } catch {
            throw new DocError("invalid_doc");
          }
          if (!source.trim() || source.includes("\0")) {
            throw new DocError("invalid_doc");
          }
          assetBaseDir = posix.dirname(resolvedSource);
        } else {
          source = (args.markdown ?? args.html)!;
        }

        if (args.attachments !== undefined) {
          if (args.attachments.length > 0) {
            const { directory, team, sandbox } = await getWorkspace();
            const seenNames = new Set<string>();
            let remaining = DOC_ATTACHMENT_MAX_BYTES;
            for (const attachment of args.attachments) {
              ctx.abortSignal?.throwIfAborted();
              const resolved = await resolveStrictWorkspaceFile(sandbox, attachment.path, directory, team, ctx.abortSignal);
              const name = docAttachmentName(attachment.name, resolved);
              const nameKey = name.toLowerCase();
              if (!isValidDocAttachmentName(name)) throw new Error("Give each attachment a file name of up to 120 characters that does not start or end with a dot.");
              if (seenNames.has(nameKey)) throw new Error("Give each attachment a different name.");
              const fileBytes = await readBoundedWorkspaceFile(sandbox, resolved, remaining, ctx.abortSignal);
              try {
                validateDocAttachmentBytes(fileBytes);
              } catch {
                throw new DocError("invalid_doc");
              }
              remaining -= fileBytes.byteLength;
              seenNames.add(nameKey);
              attachments.push({ path: `attachments/${name}`, bytes: fileBytes });
            }
            attachments.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
          }
        } else if (updating) {
          try {
            const carried = await readDocCarryForwardAttachments({
              actor,
              docId: args.docId!,
              expectedVersion: args.expectedVersion,
              title: args.title,
              blobs: store,
            });
            attachments = carried.attachments;
          } catch (error) {
            if (error instanceof DocError && error.code === "missing_file") {
              throw new StoredSourceVerificationError();
            }
            throw error;
          }
        }

        assertGroundedDocLinks({
          source,
          format: sourceFormat,
          attachments: args.attachments !== undefined ? attachments : [],
          calls: sessionCalls,
          messages: ctx.messages,
          allowedOrigins: [origin, publicOrigin],
        });

        let effectiveTitle = args.title;
        let sources: readonly DocDataSource[] = live?.sources ?? [];
        if (updating) {
          const { doc, currentVersionId } = await readDoc({ ...actor, docId: args.docId! });
          if (!live) sources = await docDataSources(currentVersionId);
          effectiveTitle = doc.title;
          if (doc.visibility === "public" && (!ctx.approval || needsUserApproval(auth) !== "user-approval")) throw new DocError("visibility_conflict");
          expectedVisibility = doc.visibility;
        }

        targetDocId = args.docId ?? randomUUID();
        const publisher = userId ? await db.query.user.findFirst({
          where: { id: userId }, columns: { locale: true, email: true },
        }) : null;
        needsChatFiles = !scheduled && (!userId || isPlaceholderEmail(publisher?.email));
        if (scheduled && current?.authenticator !== "waka-web") {
          // A scheduled post can reach teammates other than the task creator.
          const unlinkedMember = await db.query.member.findFirst({
            where: {
              organizationId: orgId,
              user: { OR: PLACEHOLDER_EMAIL_DOMAINS.map(domain => ({ email: { ilike: `%@${domain}` } })) },
            },
            columns: { id: true },
          });
          needsChatFiles = !!unlinkedMember;
        }
        if (sourceFormat === "html") {
          requireDocDataNames(source, sources);
          bytes = Buffer.from(source);
          assets = [];
          warnings = [];
        } else {
          if (sources.length) throw new Error("This Doc shows live data. Publish html to keep it, or pass data: [] to remove it.");
          const locale = detectDocLocale(effectiveTitle!, source, publisher?.locale);
          const runtimeBaseUrl = new URL("/docs-runtime", origin).href;
          const attachmentDigests = attachments.map((item) => ({
            name: posix.basename(item.path),
            size: item.bytes.byteLength,
            sha256: sha256Hex(item.bytes),
          }));

          const rendered = await renderDocMarkdown({
            title: effectiveTitle!,
            markdown: source,
            locale,
            runtimeBaseUrl,
            docId: targetDocId,
            attachments: attachmentDigests,
            readAsset: async (assetPath, remainingBytes) => {
              const { directory, team, sandbox } = await getWorkspace();
              const baseDir = assetBaseDir ?? directory;
              const resolvedAsset = await resolveStrictWorkspaceFile(sandbox, posix.join(baseDir, assetPath), directory, team, ctx.abortSignal);
              return readBoundedWorkspaceFile(sandbox, resolvedAsset, remainingBytes, ctx.abortSignal);
            },
          });
          bytes = rendered.bytes;
          assets = rendered.assets;
          warnings = rendered.warnings;
        }
        ctx.abortSignal?.throwIfAborted();
      } catch (error) {
        const mapped = mapDocError(error);
        if (mapped) throw mapped;
        throw error;
      }

      // Write phase: commit snapshot bytes + metadata (and stage for external Slack DM review when applicable).
      try {
        const result = await publishDoc({
          actor,
          blobs: store,
          title: updating ? undefined : args.title,
          docId: updating ? args.docId : undefined,
          createId: updating ? undefined : targetDocId,
          expectedVersion: updating ? args.expectedVersion : undefined,
          expectedVisibility,
          visibility: restricted ? "specific" : undefined,
          sharedMemberIds,
          sourceFormat,
          data: live?.sources,
          confirmData: live?.review?.confirmData,
          bytes,
          source: Buffer.from(source),
          assets,
          attachments,
          allowedRuntimeOrigin: origin,
        });
        const url = docUrl(result.doc.id, { visibility: review ? "team" : result.doc.visibility, primaryOrigin: origin, publicOrigin });
        if (review && userId) {
          const snapshot = { id: result.doc.id, version: result.version.number, title: result.doc.title, visibility: result.doc.visibility, url };
          try {
            ctx.abortSignal?.throwIfAborted();
            await stageSlackDoc(orgId, sessionId!, turn!.id, snapshot, userId);
          } catch (error) {
            await applyDocReview({ organizationId: orgId, userId }, [snapshot], "discard").then(async deleted => {
              if (deleted.length) await deletePrefixObjects(store.objects(), `${orgId}/docs/${snapshot.id}/`);
            }).catch(() => console.warn("Slack Doc staging rollback failed"));
            throw error;
          }
        }
        if (!review && !updating && result.changed && result.version.number === 1) {
          captureProductEvent("waka_artifact_created", { userId, orgId, source: "agent", key: result.doc.id, at: result.version.createdAt }, { kind: "doc", visibility: result.doc.visibility, source_format: result.version.sourceFormat });
        }
        await captureDocDataChange(result, actor, "chat");
        // The first reader gets rows at once. A failed read shows on the page and is tried again on the next view.
        const loaded = await docLiveData({ ...result, currentVersion: result.version.number }, true).catch(() => null);
        return {
          docId: result.doc.id,
          title: result.doc.title,
          kind: docKind(!!loaded),
          ...(loaded && { data: Object.entries(loaded.sources).map(([name, { rows, updatedAt }]) => ({ name, rows: rows.length, loaded: updatedAt !== null })) }),
          version: result.version.number,
          changed: result.changed,
          format: result.version.sourceFormat,
          visibility: result.doc.visibility,
          ...(readers && { sharing: "Shared with the people currently in this goal and workspace admins." +
            (args.visibility === "team" ? " To share with the whole team, the Doc creator or an admin can ask Setall in a direct chat to share this Doc with the team and approve the change." : "") }),
          ...(result.doc.visibility === "team" && needsChatFiles ? { requesterCannotOpenTeamDoc: true } : {}),
          attachments: attachments.map((item) => ({ name: posix.basename(item.path), size: item.bytes.byteLength })),
          ...(warnings.length ? { warnings } : {}),
          url,
        };
      } catch (error) {
        if (sourceFormat === "html" && error instanceof DocError && ["unsupported_resources", "invalid_doc"].includes(error.code)) {
          throw new Error("Provide a complete self-contained HTML document up to 2 MiB. Inline scripts and styles only, no external resources, frames, forms or network calls. With live data the page also cannot contain <link>, <object> or <embed>, and none of these tags may appear in its script text.");
        }
        const mapped = mapDocError(error);
        if (mapped) throw mapped;
        throw new Error(`Could not confirm Doc publication. ${WRITE_UNKNOWN}`);
      }
    },
  });
}

const deleteInputSchema = z.object({ docId: z.string().trim().min(1).max(128) }).strict();
type DeleteTarget = { site?: boolean; docId: string; title: string; visibility: string; locale: Locale };

// Eve rechecks the request after the user answers, possibly in another process.
// Keep the original title and sharing state so a stale approval cannot break a newly public link.
const deleteTargets = defineState<{ turnId: string; calls: Record<string, DeleteTarget> }>(
  "waka.docs.deleteTargets", () => ({ turnId: "", calls: {} }),
);

function formatDeleteDocPrompt(target: DeleteTarget) {
  const title = target.title.replace(/[\s\u0085\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
  const shared = target.visibility === "public";
  if (target.site) return {
    en: `Permanently delete Site “${title}”, all its versions and all stored data? This cannot be undone.`,
    zh: `永久删除站点「${title}」、所有版本及其存储的全部数据？此操作无法撤销。`,
    "pt-BR": `Excluir permanentemente o Site “${title}”, todas as versões e todos os dados armazenados? Não é possível desfazer esta ação.`,
    de: `Site „${title}“, alle Versionen und alle gespeicherten Daten endgültig löschen? Dies lässt sich nicht rückgängig machen.`,
  }[target.locale];
  switch (target.locale) {
    case "zh":
      return `永久删除文档「${title}」及其所有版本？\n文档 ID：${target.docId}` +
        (shared ? "\n此文档已公开分享，删除后公开链接会立即失效。" : "");
    case "pt-BR":
      return `Excluir permanentemente o documento “${title}” e todas as versões?\nID: ${target.docId}` +
        (shared ? "\nEste documento é público. O link público deixará de funcionar imediatamente após a exclusão." : "");
    case "de":
      return `Dokument „${title}“ und alle Versionen endgültig löschen?\nDokument-ID: ${target.docId}` +
        (shared ? "\nDieses Dokument ist öffentlich freigegeben. Der öffentliche Link wird beim Löschen sofort ungültig." : "");
    case "en":
      return `Permanently delete Doc “${title}” and all its versions?\nDoc ID: ${target.docId}` +
        (shared ? "\nThis Doc is publicly shared. Deleting it will immediately invalidate its public share link." : "");
  }
}

async function managingActor(session: ToolContext["session"], change = "Doc deletion") {
  const { auth } = session;
  if (session.schedule || auth.current?.attributes.eventRunId || auth.current?.attributes.scheduledSegmentId || auth.current?.attributes.scheduledOccurrenceId || isSlackGuest(auth)) {
    throw new Error(`${change} requires an interactive internal team chat.`);
  }
  const audience = await requireTeamAudience(auth);
  if (!teamAudience(audience) || await hasSlackReview(session, session.turn?.id)) {
    throw new Error(`${change} requires an interactive internal team chat.`);
  }
  const { orgId, userId } = await requireMember(auth);
  if (!userId) throw new Error("A current workspace member is required.");
  return { organizationId: orgId, userId, teamOnly: audience !== "direct" };
}

function deletionError(error: unknown) {
  if (error instanceof SiteError) return error;
  if (!(error instanceof DocError)) return null;
  if (error.code === "not_found") return new Error("The Doc could not be found in this team.");
  if (error.code === "site_removal_failed_retry") return new Error("Site removal failed. The Doc was kept. Retry deletion.");
  if (error.code === "forbidden") return new Error("Only the Doc creator or a workspace admin can delete this Doc.");
  if (error.code === "visibility_conflict" || error.code === "version_conflict") {
    return new Error("The Doc's title or sharing changed. Request deletion again for a new confirmation.");
  }
  return error;
}

export function deleteDocTool(blobs: () => BlobStore = workspaceBlobStore) {
  return defineTool({
    description: "Permanently delete a published Doc and all versions after the requester confirms. Use the docId from /p/{id} or list_docs. If several Docs match, ask which one.",
    inputSchema: deleteInputSchema,
    availableInSubagents: false,
    approval: {
      async request({ callId, session, toolInput }) {
        try {
          const { docId } = parseToolInput(deleteInputSchema, toolInput);
          const actor = await managingActor(session);
          const { doc, canManage, sourceFormat } = await readDoc({ ...actor, docId });
          if (!canManage) throw new DocError("forbidden");
          const locale = inferApprovalLocale(doc.title, await memberLocale(actor.userId));
          const turnId = session.turn.id;
          deleteTargets.update(previous => {
            const calls = previous.turnId === turnId ? previous.calls : {};
            if (Object.hasOwn(calls, callId)) return previous;
            return { turnId, calls: { ...calls, [callId]: { docId, title: doc.title, visibility: doc.visibility, locale, site: sourceFormat === "app" } } };
          });
          return needsUserApproval(session.auth);
        } catch (error) {
          const reason = deletionError(error)?.message ?? (error instanceof Error ? error.message : "Could not verify Doc deletion.");
          return { type: "denied", reason };
        }
      },
      response: sameDocMemberResponder,
      prompt({ callId, input }) {
        const target = deleteTargets.get().calls[callId];
        if (target?.docId !== input.docId.trim()) throw new Error("Doc deletion details are unavailable.");
        return formatDeleteDocPrompt(target);
      },
    },
    async execute({ docId }, ctx) {
      const actor = await managingActor(ctx.session);
      if (!sameInteractiveRequester(ctx.session.auth.current, ctx.approval?.responder)) {
        throw new Error("Deleting a Doc requires the requester's approval.");
      }
      const { turnId, calls } = deleteTargets.get();
      const target = calls[ctx.callId];
      if (turnId !== ctx.session.turn.id || target?.docId !== docId) throw new Error("Doc deletion details are unavailable.");
      const store = blobs();
      try {
        const result = await deleteDocSafely(actor, docId, store, target);
        return { docId, title: target.title, visibility: target.visibility, ...result };
      } catch (error) {
        throw deletionError(error) ?? new Error(`Could not confirm Doc deletion. ${WRITE_UNKNOWN}`);
      }
    },
  });
}

const manageInputSchema = z.object({
  action: z.enum(["rename", "restore", "make_private", "share_only_with", "add_people", "remove_people", "turn_off_public_link", "share_team", "make_public"]),
  docId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(200).optional().describe("rename: the new title."),
  version: z.number().int().min(1).max(999_999_999).optional().describe("restore: the earlier version number to bring back."),
  people: z.array(z.string().trim().min(1).max(320)).min(1).max(50).optional().describe("share_only_with, add_people, remove_people: teammates by email or exact name."),
  language: z.enum(LOCALES).optional().describe("Language the person is writing in."),
}).strict();

type ManagingActor = Awaited<ReturnType<typeof managingActor>>;

/** Who could open the Doc before and after, by the rules of the Share dialog on its page. */
async function planSharing({ action, docId, people }: z.infer<typeof manageInputSchema>, actor: ManagingActor, session: ToolContext["session"]) {
  const { organizationId } = actor, turnOff = action === "turn_off_public_link";
  const teamBroad = turnOff || action === "make_public" || action === "share_team";
  // Changing named readers or narrowing to private names people on the card and result, so keep it in a direct chat.
  if (actor.teamOnly && !teamBroad) {
    throw new Error(movedToPrivate("Who can open a Doc is only changed in a direct chat with Setall or with Share on its page. Nothing changed.",
      await privateChatUrl(organizationId, session.auth.current?.authenticator), docUrl(docId, { visibility: "team", primaryOrigin: authBaseURL(), publicOrigin: docsPublicOrigin() })));
  }
  let read;
  try {
    read = await readDoc({ ...actor, docId });
  } catch (error) {
    if (actor.teamOnly && error instanceof DocError && error.code === "not_found" && (action === "share_team" || action === "make_public")) {
      throw new Error(movedToPrivate("No team Doc with this ID was found here. If it is restricted to specific people, change who can open it in a direct chat with Setall or with Share on its page. Nothing changed.",
        await privateChatUrl(organizationId, session.auth.current?.authenticator), docUrl(docId, { visibility: "team", primaryOrigin: authBaseURL(), publicOrigin: docsPublicOrigin() })));
    }
    throw error;
  }
  const { doc, currentVersionId, canManage } = read;
  if (!canManage) throw new DocError("forbidden");
  const { memberId, role } = await settingsActor(session.auth), specific = doc.visibility === "specific";
  if (turnOff && doc.visibility !== "public") throw new Error("This Doc has no public link. Nothing changed.");
  if (!specific && (action === "add_people" || action === "remove_people")) {
    throw new Error(`${doc.visibility === "team" ? "Everyone in the team" : "Anyone with the link"} can already open this Doc. To limit it to named people, use share_only_with.`);
  }
  const current = specific ? await listDocAccessMembers(actor, docId) : [], before = current.map(row => row.memberId).sort();
  const named = people ? await db.query.member.findMany({
    where: { organizationId, id: { in: await resolveDocReaders(organizationId, people) } }, columns: { id: true, userId: true, role: true },
    with: { user: { columns: { name: true, email: true } } },
  }) : [];
  const names = new Map([...current.map(row => ({ id: row.memberId, user: row })), ...named].map(({ id, user }) => {
    const name = user.name?.trim(), email = isPlaceholderEmail(user.email) ? "" : user.email;
    return [id, name && email ? `${name} (${email})` : name || user.email];
  }));
  const list = (ids: string[]) => ids.map(id => names.get(id)!).sort();
  const missing = action === "remove_people" ? named.filter(({ id }) => !before.includes(id)).map(({ id }) => id) : [];
  if (missing.length) throw new Error(`This Doc is not shared with ${list(missing).join(", ")}. The creator and workspace admins can always open it. Nothing changed.`);
  // As in the dialog, the creator and admins are never on the list, unless an admin was added before getting that role.
  const always = named.filter(row => !before.includes(row.id) && (row.userId === doc.createdByUserId || isOrgAdminRole(row.role))).map(row => row.id);
  const chosen = named.map(row => row.id).filter(id => !always.includes(id));
  const after = (action === "share_only_with" ? chosen : action === "add_people" ? [...new Set([...before, ...chosen])]
    : action === "remove_people" ? before.filter(id => !chosen.includes(id)) : []).sort();
  const visibility: DocVisibility = turnOff || action === "share_team" ? "team" : action === "make_public" ? "public" : "specific";
  if (visibility === "public" && await db.query.docVersion.findFirst({ where: { docId, sourceFormat: "app" }, columns: { id: true } })) {
    throw new Error("This Site requires sign-in and cannot have a public link.");
  }
  if (visibility === doc.visibility && before.join() === after.join()) {
    throw new Error("Exactly these people can already open this Doc. The creator and workspace admins always can. Nothing changed.");
  }
  const wider = visibility === "public" || specific && (visibility === "team" || after.some(id => !before.includes(id)));
  const sources = wider ? await docDataSources(currentVersionId) : [];
  const sourceAccounts = sources.length ? await docDataAccounts(sources) : [];
  if (sourceAccounts.some(({ personal }, index) => personal && sources[index]!.memberId !== memberId)) throw new DocError("data_owner_required");
  if (actor.teamOnly && sourceAccounts.some(({ personal }) => personal)) {
    throw new Error(movedToPrivate("This Doc uses a personal live data source, so making it public is confirmed in a direct chat with Setall or with Share on its page. Nothing changed.",
      await privateChatUrl(organizationId, session.auth.current?.authenticator), docUrl(docId, { visibility: "team", primaryOrigin: authBaseURL(), publicOrigin: docsPublicOrigin() })));
  }
  const confirmData = sources.length ? await docDataConfirmation(currentVersionId, sources, visibility, after) : undefined;
  return {
    pin: JSON.stringify([action, doc.id, doc.title, currentVersionId, doc.visibility, before, visibility, after, confirmData]),
    /** People outside could open it, or the console asks again: a public link, or live data that more people will see. */
    asks: doc.visibility === "public" || visibility === "public" || sources.length > 0,
    /** The change itself. A model reads it more reliably than both full lists of readers on the card. */
    change: { doc: doc.title, ...(action === "remove_people" ? { remove: list(chosen) } : action === "add_people" ? { giveAccessTo: list(chosen) }
      : action === "share_team" ? { giveAccessTo: "Everyone in the team" }
      : { openToNow: specific ? list(before) : "Everyone in the team", ...(action === "share_only_with" && { onlyThesePeople: list(chosen) }) }) },
    async lines(locale: Locale): Promise<Line[]> {
      const labels = SETTINGS_LABELS[locale];
      const who = (scope: DocVisibility, ids: string[]) => scope === "public" ? labels.anyoneWithLink : scope === "team" ? labels.wholeTeam
        : [labels.creatorAndAdmins, ...list(ids)].join(", ");
      return [
        { to: doc.title }, { label: labels.now, to: who(doc.visibility, before) }, { label: labels.after, to: who(visibility, after) },
        ...(doc.visibility === "public" ? [labels.linkOff] : []),
        ...(visibility === "public" ? [labels.publicReaders] : visibility === "team" && specific ? [labels.teamReaders] : []),
        // The first line names the viewers again.
        ...(sources.length ? (await docDataLines(sources, { visibility, memberIds: [] }, locale)).slice(1) : []),
      ];
    },
    async apply() {
      await manageDoc({ ...actor, role, source: "agent" }, doc.id, {
        visibility, sharedMemberIds: visibility === "specific" ? after : undefined, confirmData, reviewed: { visibility: doc.visibility, memberIds: before, currentVersionId },
      });
      return {
        ok: true, docId: doc.id, title: doc.title, visibility: visibility === "specific" && !after.length ? "private" : visibility,
        ...(visibility === "public" && { url: docUrl(doc.id, { visibility, primaryOrigin: authBaseURL(), publicOrigin: docsPublicOrigin() }) }),
        ...(after.length && { sharedWith: list(after) }), ...(always.length && { alwaysHaveAccess: list(always) }),
      };
    },
  };
}

/** What the check reads about a change of who in the team can open a Doc. */
const TEAM_READERS: Partial<Record<z.infer<typeof manageInputSchema>["action"], string>> = {
  make_private: "Makes a Doc private: from now on only its creator and the team's admins can open it. It can be shared again.",
  share_only_with: "Limits who can open a Doc to these people, next to its creator and the team's admins, who always can. It can be shared again.",
  remove_people: "Removes these people from the list of who can open a Doc. Everyone else on the list keeps access. They can be added again.",
  add_people: "Lets these colleagues open a Doc, too. They can be removed again.",
  share_team: "Lets everyone in the team open a Doc. It can be limited again.",
};

export function manageDocTool(blobs: () => BlobStore = workspaceBlobStore) {
  async function plan(input: z.infer<typeof manageInputSchema>, session: ToolContext["session"]) {
    const { action, docId, title, version, people } = input;
    if (action === "rename" ? !title || version !== undefined || people : action === "restore" ? !version || title !== undefined || people
      : title !== undefined || version !== undefined || !people === ["share_only_with", "add_people", "remove_people"].includes(action)) {
      throw new Error("Pass a new title to rename a Doc, a version number to restore one, or people for share_only_with, add_people and remove_people.");
    }
    const actor = await managingActor(session, "Changing a Doc");
    if (action !== "rename" && action !== "restore") return { actor, ...await planSharing(input, actor, session) };
    const { doc, currentVersion, currentVersionId, canManage, sourceFormat } = await readDoc({ ...actor, docId });
    if (!canManage) throw new DocError("forbidden");
    if (action === "rename" && sourceFormat === "app") {
      throw new Error("Sites with sign-in cannot be renamed with manage_doc. Pass the new title to publish_site or site_preview (action='create') along with docId, expectedVersion, path and changes so the live Site updates in one step.");
    }
    if (title === doc.title) throw new Error("The Doc already has this title. Nothing changed.");
    if (version !== undefined) {
      if (version === currentVersion) throw new Error(`Version ${version} is already the current version. Nothing changed.`);
      if (version > currentVersion) throw new Error(`The latest version is ${currentVersion}.`);
    }
    const pin = [action, doc.id, doc.title, doc.visibility, currentVersion, title ?? version];
    if (version === undefined) return { actor, doc, currentVersion, site: false, live: undefined, pin: JSON.stringify(pin) };
    const selected = await readDoc({ ...actor, docId, version });
    const site = selected.sourceFormat === "app";
    const restored = selected.version.id;
    const sources = await docDataSources(restored);
    if (docDataFingerprint(sources) === docDataFingerprint(await docDataSources(currentVersionId))) {
      return { actor, doc, currentVersion, site, live: undefined, pin: JSON.stringify(pin) };
    }
    const memberIds = (await listDocAccessMembers(actor, docId)).map(row => row.memberId).sort();
    const confirmData = await docDataConfirmation(restored, sources, doc.visibility, memberIds);
    return {
      actor, doc, currentVersion, site,
      pin: JSON.stringify([...pin, confirmData]),
      live: { sources, memberIds, confirmData },
    };
  }
  function failure(error: unknown) {
    if (!(error instanceof DocError)) return null;
    if (error.code === "not_found") return new Error("The Doc or version could not be found in this team.");
    if (error.code === "forbidden") return new Error("Only the Doc creator or a workspace admin can change this Doc. Ask one of them.");
    if (error.code === "version_conflict") return new Error("The Doc changed. Request fresh approval.");
    return liveDataError(error) ?? error;
  }
  return defineTool({
    description: "Rename a published Doc, restore one of its earlier versions as the new current version, or change who can open it, only when explicitly asked. " +
      "make_private leaves the creator and workspace admins. share_only_with replaces the list of people, add_people and remove_people change it. turn_off_public_link leaves the whole team. " +
      "share_team grants team access and make_public grants anyone with the link access (in a shared room, only for team or public Docs without personal live data sources). " +
      "Uses the docId from /p/{id} or list_docs. When it needs approval, the requester sees a card by itself, including any live data others will see. To change content or live data, use publish_doc. To rename a Site with sign-in, pass the new title to publish_site or site_preview instead.",
    inputSchema: manageInputSchema,
    availableInSubagents: false,
    approval: reviewedApproval("doc-change-target", async (toolInput, { session }) => {
      const input = parseToolInput(manageInputSchema, toolInput);
      const planned = await plan(input, session).catch(error => { throw failure(error) ?? error; });
      const { actor, pin } = planned, locale = input.language ?? await memberLocale(actor.userId), channel = session.auth.current!.authenticator;
      const check = (description: string, change: Record<string, unknown>) => ({
        action: "manage_doc." + input.action, description, locale, reaches: "only colleagues in the team", input: change,
      });
      if ("apply" in planned) return {
        actor, pin, prompt: settingsPrompt("shareDoc", await planned.lines(locale), locale, channel),
        ...(!planned.asks && TEAM_READERS[input.action] && { check: check(TEAM_READERS[input.action]!, planned.change) }),
      };
      const { doc, currentVersion, live } = planned, labels = SETTINGS_LABELS[locale];
      const lines = input.action === "rename" ? [{ from: doc.title, to: input.title }] : [
        { to: doc.title }, { label: labels.version, to: String(input.version) }, { label: labels.current, to: String(currentVersion) },
        ...(planned.site ? [{
          en: "Only the Site code will be restored. Stored data stays as it is.",
          zh: "只恢复站点代码，已存储的数据保持不变。",
          "pt-BR": "Só o código do Site será restaurado. Os dados armazenados permanecerão como estão.",
          de: "Nur der Code der Site wird wiederhergestellt. Gespeicherte Daten bleiben unverändert.",
        }[locale]] : []),
        ...(live ? await docDataLines(live.sources, { visibility: doc.visibility, memberIds: live.memberIds }, locale) : []),
      ];
      return {
        actor, pin, prompt: settingsPrompt(input.action === "rename" ? "renameDoc" : "restoreDoc",
          [...lines, ...(doc.visibility === "public" ? [labels.publicDoc] : [])], locale, channel),
        // Readers outside see a public Doc change, and the console confirms a restore.
        ...(input.action === "rename" && doc.visibility !== "public" && { check: check("Renames a Doc.", { from: doc.title, to: input.title }) }),
      };
    }),
    async execute(raw, ctx) {
      const input = parseToolInput(manageInputSchema, raw);
      const requireSamePlan = await claimReview("doc-change-target", await managingActor(ctx.session, "Changing a Doc"), ctx);
      const planned = await plan(input, ctx.session).catch(error => { throw failure(error) ?? error; });
      requireSamePlan(planned.pin);
      try {
        if ("apply" in planned) return await planned.apply();
        const { actor, doc, currentVersion, live } = planned;
        if (input.action === "rename") {
          const renamed = await updateDoc(actor, doc.id, { title: input.title });
          return { ok: true, docId: doc.id, previousTitle: doc.title, title: renamed.title };
        }
        const restored = await restoreDocVersion(actor, doc.id, { version: input.version!, expectedVersion: currentVersion, confirmData: live?.confirmData }, blobs(), "chat");
        return { ok: true, docId: doc.id, title: doc.title, restoredVersion: input.version, version: restored.version.number,
          ...(restored.version.sourceFormat === "app" && { storedDataRestored: false, message: "Site code restored. Stored data unchanged." }) };
      } catch (error) {
        throw failure(error) ?? new Error(`Could not confirm the Doc change. ${WRITE_UNKNOWN}`);
      }
    },
  });
}

export function exportDocPdfTool(blobs: () => BlobStore = workspaceBlobStore, pdf = exportDocPdf, origin = authBaseURL()) {
  return defineTool({
    description: "Send a published Doc as a PDF to the current chat when the requester asks for it. Use a reader link or ID for an external Slack requester’s own Doc in this channel. Team members can also use a title. If multiple titles match, ask which Doc they want and suggest pasting its reader link. Never choose by order or title similarity.",
    inputSchema: z.object({ doc: z.string().trim().min(1).max(1000), version: z.number().int().min(1).max(999_999_999).optional() }).strict(),
    outputSchema: docPdfDelivery,
    endsTurn: true,
    availableInSubagents: false,
    async execute({ doc, version }, ctx) {
      const auth = ctx.session.auth.current;
      const reader = await docActor(ctx.session, "export");

      let docId: string;
      if (/^\/(?:p|docs)\//.test(doc) || /^https?:\/\//i.test(doc)) {
        const url = new URL(doc, origin);
        // Reader links are /p/{id}; links shared before the move use /docs/{id}.
        const match = /^\/(?:p|docs)\/([a-z0-9_-]+)\/?$/i.exec(url.pathname);
        if (!match) throw new DocError("not_found");
        docId = match[1];
        version ??= docVersionParam(url);
      } else if (z.uuid().or(z.cuid()).safeParse(doc).success) {
        docId = doc;
      } else {
        const { items } = await listDocs(reader, { query: doc, limit: 2 });
        if (items.length > 1) throw new Error("More than one Doc matches this title. Ask which Doc to export or request its reader link.");
        if (!items[0]) throw new DocError("not_found");
        docId = items[0].id;
      }

      const telegramChatId = ctx.channel?.metadata.chatId;
      if (auth?.authenticator === "waka-telegram" &&
          (typeof telegramChatId !== "string" || telegramChatId !== auth.attributes.telegramUserId)) {
        throw new Error("Your Telegram account is no longer linked to this chat.");
      }
      if (auth?.authenticator === "waka-web" && reader.userId === null) {
        const { webRecipientUserId, webThreadId } = auth.attributes;
        if (!webRecipientUserId || typeof webRecipientUserId !== "string" || !webThreadId ||
            !parseWebThreadId(webThreadId) || webThreadId !== auth.attributes.threadId || webThreadId !== ctx.channel?.metadata.threadId) {
          throw new Error("Web chat has no verified file recipient.");
        }
      }
      const found = await pdf({ docId, ...reader, version, blobs: blobs() }, ctx.abortSignal).catch(error => {
        if (error instanceof DocError && error.code === "site_pdf_unsupported") throw new Error("Sites with sign-in cannot be exported as PDF.");
        throw error;
      });
      const filename = `${found.doc.title.replace(/[/\\]/g, "_")}-v${found.version.number}.pdf`;
      const selection = found.member || auth?.attributes.scheduledOccurrenceId ? { version: found.version.number } : { snapshot: found.version.sourceSha256 };
      const url = new URL(`/api/docs/${encodeURIComponent(found.doc.id)}/pdf`, origin);
      url.search = new URLSearchParams("version" in selection
        ? { version: String(selection.version) } : { snapshot: selection.snapshot }).toString();

      if (auth?.authenticator === "waka-whatsapp") {
        const threadId = ctx.channel?.metadata.threadId;
        if (typeof threadId !== "string" || threadId !== reminderChatOf(auth)?.channelId) {
          throw new Error("There is no WhatsApp chat to send this file to.");
        }
        if (found.bytes.byteLength > CHAT_FILE_LIMIT) throw new Error("The file exceeds the 25 MB WhatsApp limit.");
        const { deliverWhatsappFile } = await import("../channels/whatsapp");
        const { scheduledSegmentId, waUserId } = auth.attributes;
        const recipient = reader.userId === null && typeof scheduledSegmentId === "string" && typeof waUserId === "string"
          ? await verifyScheduledRun({ orgId: reader.organizationId, userId: null, memberId: null }, scheduledSegmentId, waUserId, threadId)
          : await requireMember(ctx.session.auth);
        await deliverWhatsappFile(threadId, {
          filename, data: Buffer.from(found.bytes), mimeType: "application/pdf",
        }, recipient, ctx.abortSignal);
      } else if (auth?.authenticator === "waka-imessage") {
        if (found.bytes.byteLength > CHAT_FILE_LIMIT) throw new Error("The file exceeds the 25 MB iMessage limit.");
        const { deliverImessage, deliverImessageFile } = await import("../channels/imessage");
        const file = { filename, data: Buffer.from(found.bytes), mimeType: "application/pdf" };
        const threadId = ctx.channel?.metadata.threadId;
        if (auth.attributes.scheduledOccurrenceId) {
          if (typeof threadId !== "string" || threadId !== auth.attributes.imessageThreadId) throw new Error("iMessage chat is unavailable.");
          await requireMember(ctx.session.auth);
          ctx.abortSignal.throwIfAborted();
          await deliverImessage(threadId, { files: [file], markdown: "" });
        } else {
          await deliverImessageFile(threadId, file, auth, ctx.abortSignal);
        }
      } else if (auth?.authenticator === "waka-telegram" && typeof telegramChatId === "string") {
        if (!await currentTelegramLink(auth, telegramChatId)) throw new Error("Your Telegram account is no longer linked to this chat.");
        await sendTelegramDocument(telegramChatId, filename, found.bytes, ctx.abortSignal);
      } else if (auth?.authenticator === "waka-teams") {
        const { deliverTeamsFile } = await import("../lib/teams-delivery");
        await deliverTeamsFile(ctx.session.auth, { filename, data: Buffer.from(found.bytes) }, ctx.abortSignal);
      }
      return { docId, ...selection, filename, url: url.href };
    },
  });
}

export function docTools(
  allowManage = false,
  sessionCalls: readonly Pick<CallObservation, "name" | "input" | "output" | "state">[] = [],
) {
  return {
    publish_doc: publishDocTool(workspaceBlobStore, authBaseURL(), sessionCalls),
    list_docs: listDocsTool(),
    read_doc: readDocTool(),
    export_doc_pdf: exportDocPdfTool(),
    ...(allowManage && { delete_doc: deleteDocTool(), manage_doc: manageDocTool() }),
  };
}

function guestDocTools(sessionCalls: Parameters<typeof docTools>[1]) {
  return {
    read_doc: readDocTool(), export_doc_pdf: exportDocPdfTool(),
    publish_doc: publishDocTool(workspaceBlobStore, authBaseURL(), sessionCalls),
  };
}

export default defineDynamic(async (ctx) => {
  if (isSlackGuest(ctx.session.auth)) {
    const room = await turnChatAudience(ctx);
    if (slackNeedsReview(room, !!ctx.session.auth.current?.attributes.scheduledOccurrenceId) ||
        !await requireMember(ctx.session.auth).catch(() => null)) return null;
    return guestDocTools(safeSessionCalls(ctx.view));
  }
  const auth = ctx.session.auth.current;
  const scope = memberScope(ctx.session.auth);
  const teamRun = scope?.userId === null && !!auth?.attributes.scheduledOccurrenceId;
  if (!scope?.userId && !teamRun) return null;
  const room = await turnChatAudience(ctx);
  if (teamRun && (!teamAudience(room.audience) || !await requireMember(ctx.session.auth).catch(() => null))) return null;
  const sessionCalls = safeSessionCalls(ctx.view);
  if (room.teamAllowed && room.audience === "external") {
    return {
      list_docs: listDocsTool(), read_doc: readDocTool(),
      publish_doc: publishDocTool(workspaceBlobStore, authBaseURL(), sessionCalls),
      ...(!slackNeedsReview(room) && { export_doc_pdf: exportDocPdfTool() }),
    };
  }
  if (room.teamAllowed && !(await hasSlackReview(ctx.session, ctx.turn?.id))) {
    const interactive = !ctx.session.schedule && !auth?.attributes.webAudience && !auth?.attributes.eventRunId && !auth?.attributes.scheduledSegmentId && !auth?.attributes.scheduledOccurrenceId && teamAudience(room.audience);
    const allowManage = interactive && await ctx.memo(["doc-member", auth?.attributes.orgId, auth?.attributes.memberId, auth?.principalId, ctx.turn?.id], () =>
      requireMember(ctx.session.auth).then(member => !!member.userId, () => false));
    return docTools(allowManage, sessionCalls);
  }
  return auth?.authenticator === "waka-slack" && !auth.attributes.scheduledOccurrenceId
    ? { publish_doc: publishDocTool(workspaceBlobStore, authBaseURL(), sessionCalls) }
    : null;
});
