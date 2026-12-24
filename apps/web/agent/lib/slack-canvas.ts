import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";
import { z } from "zod";

import { automatedTurn, liveInternalSlackChat } from "./chat-audience";
import { slackThreadTarget } from "./slack-auth";
import { RECONNECT, requireScopes, UNCONFIRMED } from "./slack-channel-manage";
import { readSlackRoom, sanitizedSlackError, slackChannelHasMember, SLACK_VERIFICATION_MS, verificationApi } from "./slack-channel-meta";
import { record, type MemberAuth } from "./tool-support";

const UNAVAILABLE = "This Slack canvas is unavailable here. Check the link and your permissions, share the canvas in this channel or ask in a DM.";
const READ_LIMIT = 30_000;
const share = z.object({ access: z.string().optional(), team_id: z.string().optional() });
const shares = z.record(z.string(), z.array(share));
const canvasFile = z.object({
  id: z.string().optional(), filetype: z.string().optional(), mimetype: z.string().optional(),
  title: z.string(), permalink: z.string().min(1), user: z.string().optional(),
  org_or_workspace_access: z.string().optional(), teams_shared_with: z.array(z.string()).optional(),
  dm_mpdm_users_with_file_access: z.array(share.extend({ user_id: z.string() })).optional(),
  shares: z.object({ public: shares.optional(), private: shares.optional() }).optional(),
});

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

async function verifiedChat(auth: MemberAuth, write: boolean, signal: AbortSignal) {
  const chat = !automatedTurn(auth) && !auth.current?.attributes.eventRunId && await liveInternalSlackChat(auth).catch(() => null);
  if (!chat) throw new Error("Slack canvases require a verified member in an internal Slack chat.");
  const scopes = write ? ["canvases:read", "canvases:write"] : ["canvases:read"];
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
  if (!await requireScopes(chat.connection.botToken, scopes, deadline)) throw new Error(UNAVAILABLE);
  return chat;
}
type Chat = Awaited<ReturnType<typeof verifiedChat>>;

async function request(chat: Chat, operation: string, body: object, signal: AbortSignal) {
  const writing = ["canvases.create", "canvases.access.set", "canvases.delete", "canvases.edit"].includes(operation);
  const api = verificationApi(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
  const response = await callSlackApi({ botToken: chat.connection.botToken, operation, body, api }).catch(() => null);
  if (!response) throw new Error(writing ? UNCONFIRMED : UNAVAILABLE);
  if (response.ok === true) return response;
  const code = sanitizedSlackError(response.error);
  if (code === "missing_scope") throw new Error(RECONNECT);
  if (code === "ratelimited") throw new Error("Slack is limiting requests. Try again in a minute.");
  if (operation === "files.info") throw new Error(UNAVAILABLE);
  if (code.startsWith("free_team")) throw new Error("This Slack plan does not allow standalone canvases. Offer a Waka Doc instead.");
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
  const chat = await verifiedChat(auth, true, signal);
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

// Check the person and the audience separately. Bot access alone proves neither.
async function accessibleCanvas(chat: Chat, id: string, signal: AbortSignal) {
  const info = await request(chat, "files.info", { file: id }, signal);
  const file = canvasFile.safeParse(info.file).data;
  if (!file || (file.id && file.id !== id) || (file.filetype !== "quip" && file.mimetype !== "application/vnd.slack-docs")) {
    throw new Error(UNAVAILABLE);
  }
  const { slackUserId, channelId, teamId, connection: { botToken } } = chat;
  const level = (value?: string) => value === "write" ? 2 : value === "none" ? 0 : 1;
  const workspace = file.org_or_workspace_access === "write" ? 2 : file.org_or_workspace_access === "read" ? 1 : 0;
  let visible = chat.audience === "direct" || chat.canvas?.id === id || workspace > 0;
  let access = file.user === slackUserId ? 2 : workspace;
  for (const user of file.dm_mpdm_users_with_file_access ?? []) {
    if (user.user_id === slackUserId) access = Math.max(access, level(user.access));
  }
  const channels = new Set<string>();
  const privateChannels = new Map<string, number>();
  let foreign = !!file.teams_shared_with?.some(team => team !== teamId);
  for (const kind of ["public", "private"] as const) {
    for (const [channel, entries] of Object.entries(file.shares?.[kind] ?? {})) {
      for (const entry of entries) {
        channels.add(channel);
        if (entry.team_id && entry.team_id !== teamId) foreign = true;
        if (entry.access === "none") continue;
        if (channel === channelId) visible = true;
        if (kind === "public" && entry.team_id === teamId) {
          visible = true;
          access = Math.max(access, level(entry.access));
        } else if (kind === "private" && /^[CG][A-Z0-9]+$/.test(channel)) {
          privateChannels.set(channel, Math.max(privateChannels.get(channel) ?? 0, level(entry.access)));
        }
      }
    }
  }
  if (!visible) throw new Error(UNAVAILABLE);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
  // Check this room first, then at most five other private channels or group DMs.
  const others = [...privateChannels.keys()].filter(channel => channel !== channelId).slice(0, 5);
  for (const channel of [channelId, ...others]) {
    const grant = privateChannels.get(channel);
    if (grant && grant > access && await slackChannelHasMember(botToken, channel, slackUserId, deadline)) access = grant;
  }
  if (!access) throw new Error(UNAVAILABLE);
  // A local team_id doesn't rule out Slack Connect. Unknown rooms cannot authorize a write.
  let canEdit = access === 2 && !foreign;
  channels.delete(channelId);
  for (const channel of channels) {
    if (!canEdit) break;
    const { audience } = await readSlackRoom(botToken, channel, deadline);
    canEdit = audience !== "external" && audience !== "unknown";
  }
  return { title: file.title, canvas: file.permalink, canEdit };
}

export async function readCanvas(auth: MemberAuth, canvas: string | undefined, signal: AbortSignal) {
  const chat = await verifiedChat(auth, false, signal);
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
  const chat = await verifiedChat(auth, true, signal);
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
