import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";

import { slackThreadTarget } from "./slack-auth";
import { missingScope, UNCONFIRMED } from "./slack-channel-manage";
import { sanitizedSlackError, verificationApi } from "./slack-channel-meta";
import { accessibleFile, unavailableFile, verifiedFileChat, type Chat } from "./slack-file-access";
import { record, type MemberAuth } from "./tool-support";

const UNAVAILABLE = unavailableFile("canvas");
const READ_LIMIT = 30_000;

function canvasId(value: string | undefined, current?: string) {
  if (value === undefined) {
    if (!current) throw new Error("Pass a Slack canvas link or file ID outside a canvas comment.");
    return current;
  }
  if (/^F[A-Z0-9]+$/.test(value)) return value;
  const id = /^https:\/\/(?:[\w-]+\.)*slack\.com\/docs\/T[A-Z0-9]+\/(F[A-Z0-9]+)\/?(?:[?#].*)?$/.exec(value)?.[1];
  if (!id) throw new Error(UNAVAILABLE);
  return id;
}

async function request(chat: Chat, operation: string, body: object, signal: AbortSignal) {
  const writing = ["canvases.create", "canvases.access.set", "canvases.delete", "canvases.edit"].includes(operation);
  const api = verificationApi(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
  const response = await callSlackApi({ botToken: chat.connection.botToken, operation, body, api }).catch(() => null);
  if (!response) throw new Error(writing ? UNCONFIRMED : UNAVAILABLE);
  if (response.ok === true) return response;
  const code = sanitizedSlackError(response.error);
  if (code === "missing_scope") throw await missingScope(chat.connection.botToken);
  if (code === "ratelimited") throw new Error("Slack is limiting requests. Try again in a minute.");
  if (operation === "files.info") throw new Error(UNAVAILABLE);
  if (code.startsWith("free_team")) throw new Error("This Slack plan does not allow standalone canvases. Offer a Setall Doc instead.");
  if (code === "canvas_editing_locked") throw new Error("Editing is locked. Ask a canvas owner to unlock it.");
  if (code.startsWith("restricted_action") || code === "not_allowed_by_team") throw new Error("Slack workspace policy blocks this action.");
  if (writing && typeof response.detail === "string" && response.detail) {
    const detail = response.detail.replace(/[<>\p{Cc}\p{Cf}]/gu, " ").slice(0, 300);
    throw new Error(`Slack rejected the change (${code}). Untrusted Slack detail: ${JSON.stringify(detail)}`);
  }
  if (operation === "canvases.access.set") throw new Error("Slack could not share the new canvas with this conversation.");
  if (operation === "canvases.create") throw new Error(`Slack could not create the canvas (${code}).`);
  throw new Error(UNAVAILABLE);
}

const content = (markdown: string) => ({ type: "markdown", markdown });

export async function createCanvas(auth: MemberAuth, title: string, markdown: string, signal: AbortSignal) {
  const chat = await verifiedFileChat(auth, "canvas", true, signal);
  const { canvas_id } = await request(chat, "canvases.create", { title, document_content: content(markdown) }, signal);
  if (typeof canvas_id !== "string" || !/^F[A-Z0-9]+$/.test(canvas_id)) throw new Error(UNCONFIRMED);
  const recipients = chat.audience === "direct" || chat.canvas ? { user_ids: [chat.slackUserId] } : { channel_ids: [chat.channelId] };
  try {
    await request(chat, "canvases.access.set", { canvas_id, access_level: "write", ...recipients }, signal);
  } catch (error) {
    // Cleanup must still run if the turn stopped after creation.
    await request(chat, "canvases.delete", { canvas_id }, AbortSignal.timeout(10_000)).catch(() => {
      throw new Error(`${(error as Error).message} Slack did not confirm cleanup. Check Slack before trying again.`);
    });
    throw error;
  }
  const info = await request(chat, "files.info", { file: canvas_id }, signal).catch(() => null);
  const canvas = record(info?.file)?.permalink;
  if (typeof canvas !== "string" || !canvas) throw new Error("The canvas was created and shared. Check Slack for its link. Do not create it again.");
  return { ok: true, canvas, title };
}

async function accessibleCanvas(chat: Chat, id: string, signal: AbortSignal) {
  const info = await request(chat, "files.info", { file: id }, signal);
  const { title, permalink, canEdit } = await accessibleFile(chat, "canvas", id, info.file, signal);
  return { title, canvas: permalink, canEdit };
}

export async function readCanvas(auth: MemberAuth, canvas: string | undefined, signal: AbortSignal) {
  const chat = await verifiedFileChat(auth, "canvas", false, signal);
  const canvas_id = canvasId(canvas, chat.canvas?.id);
  const file = await accessibleCanvas(chat, canvas_id, signal);
  const { content: markdown } = await request(chat, "canvases.getContent", { canvas_id }, signal);
  if (typeof markdown !== "string") throw new Error(UNAVAILABLE);
  return { ...file, markdown: markdown.slice(0, READ_LIMIT), ...(markdown.length > READ_LIMIT && { truncated: true }) };
}

async function sectionId(chat: Chat, id: string, find: string | undefined, thread: unknown, signal: AbortSignal) {
  if (find !== undefined) {
    const { sections } = await request(chat, "canvases.sections.lookup", { canvas_id: id, criteria: { contains_text: find } }, signal);
    if (!Array.isArray(sections)) throw new Error(UNAVAILABLE);
    if (!sections.length) throw new Error("No section matched. Read the canvas and copy visible text without Markdown marks.");
    if (sections.length > 1) throw new Error(`${sections.length} sections matched. Pass longer, unique visible text in find.`);
    const section = record(sections[0])?.id;
    if (typeof section !== "string" || !section) throw new Error(UNAVAILABLE);
    return section;
  }
  if (chat.canvas?.id !== id || typeof thread !== "string") throw new Error("Pass find to identify one section.");
  const { threadTs } = slackThreadTarget(thread);
  const { messages } = await request(chat, "conversations.replies", { channel: chat.channelId, ts: threadTs, limit: 1 }, signal);
  const root = Array.isArray(messages) && record(messages[0]);
  if (!root || root.ts !== threadTs || root.user !== "USLACKBOT" || root.subtype !== "document_comment_root") throw new Error(UNAVAILABLE);
  const section = Array.isArray(root.blocks) && record(root.blocks[0])?.block_id;
  if (typeof section !== "string" || !section) throw new Error("The commented text has already changed. Pass find to select the current text.");
  return section;
}

type Edit = { canvas?: string; operation: "replace" | "insert_after" | "insert_before" | "append" | "delete" | "rename"; find?: string; markdown?: string };

export async function editCanvas(auth: MemberAuth, { canvas, operation, find, markdown }: Edit, signal: AbortSignal) {
  if (operation !== "delete" && !markdown?.trim()) throw new Error("Pass markdown for the new text or title.");
  const chat = await verifiedFileChat(auth, "canvas", true, signal);
  const canvas_id = canvasId(canvas, chat.canvas?.id);
  // Across simultaneous tool calls and server instances, resolve the section only after the preceding edit.
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"slack-canvas:" + canvas_id}, 0))`);
    const file = await accessibleCanvas(chat, canvas_id, signal);
    if (!file.canEdit) throw new Error(UNAVAILABLE);
    const change = operation === "rename" ? { operation, title_content: content(markdown!) }
      : operation === "append" ? { operation: "insert_at_end", document_content: content(markdown!) }
      : { operation, section_id: await sectionId(chat, canvas_id, find, auth.current?.attributes.slackThreadId, signal),
        ...(operation !== "delete" && { document_content: content(markdown!) }) };
    await request(chat, "canvases.edit", { canvas_id, changes: [change] }, signal);
    return { ok: true, canvas: file.canvas, operation };
  });
}
