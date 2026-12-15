import { randomUUID } from "node:crypto";
import type { SlackApiOptions } from "@chat-adapter/slack/api";
import { db, deletePrefixObjects, tables, updateDoc } from "@waka/db";
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { ChannelEventContext } from "eve/channels";
import type { SlackEventContext } from "eve/channels/slack";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { docsPublicOrigin } from "../../lib/docs-origin";
import { docReaderPath } from "../../lib/doc-path";
import { isSlackExternalPermissionsEnabled, isSlackExternalUxEnabled } from "../../lib/feature-flags";
import type { Locale } from "../../lib/locale";
import { resolveSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import type { SlackReviewRecipient } from "./chat-audience";
import { memberLocale } from "./connector-sign-in";
import { readSlackRoom } from "./slack-channel-meta";
import { linkifySlackMarkdown } from "./slack-markdown";
import { resolveSlackMember } from "./slack-member";
import { fetchSlack, slackWebhookContext } from "./slack-webhook";
import { memberScope, record, type MemberAuth } from "./tool-support";

export const SLACK_EXT_REVIEW_POST_ACTION_ID = "waka_ext_review_post";
export const SLACK_EXT_REVIEW_REJECT_ACTION_ID = "waka_ext_review_reject";

type Context = ChannelEventContext<SlackEventContext>;
type FileRef = { key: string; filename: string };
type DocRef = { id: string; title: string; url: string };
type Review = {
  connectionId: string;
  orgId: string;
  memberId: string;
  userId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  threadTs: string;
  locale: Locale;
  text: string;
  files: FileRef[];
  docs: DocRef[];
  dmChannelId: string;
  messages: string[];
  previews: string[];
};

const copy = {
  en: {
    legacyWarning: (channel: string) => `The thread in <#${channel}> may include external people. Review before posting.`,
    legacyDocWarning: (channel: string) => `Approval makes these Docs public. Anyone with the link can view them. Waka will post the links in <#${channel}>.`,
    legacyPost: "Post here",
    warning: (channel: string, link?: string) =>
      `Posts in <#${channel}>${link ? ` as a reply in <${link}|this thread>` : ""} once you approve.\n` +
      "External channel replies require preview by default to help prevent sharing internal data. Admins can adjust this in <https://openwaka.com/channels|Chat apps>.",
    docWarning: "Approval makes these Docs public. Anyone with the link can view them.",
    post: (name?: string) => name ? `Post to #${name}` : "Post to thread", reject: "Reject",
    failed: "I couldn't send the review to your DM. Nothing was posted. Please try again.",
    retry: "I couldn't post the draft. You can retry from the review card.",
    partial: "Only part of the draft was posted. Check the thread before sending anything else.",
  },
  zh: {
    legacyWarning: (channel: string) => `<#${channel}> 的原消息串中可能有外部人员，请确认后再发送。`,
    legacyDocWarning: (channel: string) => `确认后，这些文档将公开，任何有链接的人都能查看。Waka 会把链接发到 <#${channel}> 的原消息串。`,
    legacyPost: "发送到群里",
    warning: (channel: string, link?: string) =>
      `确认后将以回复形式发送到 <#${channel}> 的${link ? `<${link}|原消息串>` : "原消息串"}。\n` +
      "外部频道默认先由你私聊预览再发送，以防误发内部信息。管理员可在 <https://openwaka.com/channels|聊天应用> 调整。",
    docWarning: "确认后，这些文档将公开，任何有链接的人都能查看。",
    post: (name?: string) => name ? `发送到 #${name}` : "发送到群里", reject: "拒绝",
    failed: "无法私信你审核草稿，群里没有发送任何内容。请重试。",
    retry: "草稿发送失败，请在审核卡片上重试。",
    partial: "草稿只发送了一部分。请先查看原消息串，再决定是否补发。",
  },
  "pt-BR": {
    legacyWarning: (channel: string) => `A conversa em <#${channel}> pode incluir pessoas externas. Revise antes de publicar.`,
    legacyDocWarning: (channel: string) => `Ao aprovar, você torna estes documentos públicos. Qualquer pessoa com o link poderá vê-los. A Waka publicará os links em <#${channel}>.`,
    legacyPost: "Publicar aqui",
    warning: (channel: string, link?: string) =>
      `Ao aprovar, a Waka publica a resposta em <#${channel}>${link ? ` <${link}|nesta conversa>` : ""}.\n` +
      "Por padrão, respostas em canais externos passam por prévia para evitar compartilhar dados internos. Admins podem ajustar em <https://openwaka.com/channels|Apps de mensagem>.",
    docWarning: "Ao aprovar, você torna estes documentos públicos. Qualquer pessoa com o link poderá vê-los.",
    post: (name?: string) => name ? `Publicar em #${name}` : "Publicar no canal", reject: "Rejeitar",
    failed: "Não consegui enviar a prévia por mensagem direta. Nada foi publicado. Tente de novo.",
    retry: "Não consegui publicar o rascunho. Tente novamente pelo cartão de revisão.",
    partial: "Só parte do rascunho foi publicada. Confira a conversa antes de enviar mais conteúdo.",
  },
};

const filePrefix = (orgId: string) => `openwaka:slack-review-files:${orgId}`;
const docPrefix = (orgId: string) => `openwaka:slack-review-docs:${orgId}`;
const reviewPrefix = (orgId: string) => `openwaka:slack-review:${orgId}`;
const turnPrefix = (orgId: string) => `openwaka:slack-review-turn:${orgId}`;
const expires = () => new Date(Date.now() + 24 * 60 * 60_000).toISOString();

// Eve can number turns locally to a session, including separate sessions in the same Slack thread.
const turnKey = (sessionId: string, turnId: string) => JSON.stringify([sessionId, turnId]);

export async function markExternalSlackTurn(orgId: string, sessionId: string, turnId: string, userId: string | null) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${turnPrefix(orgId)}, ${turnKey(sessionId, turnId)}, ${JSON.stringify({ userId })}, ${expires()})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET expires_at = EXCLUDED.expires_at
  `);
}

export async function isExternalSlackTurn(orgId: string, sessionId: string, turnId: string) {
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix IN (${turnPrefix(orgId)}, ${docPrefix(orgId)}) AND cache_key = ${turnKey(sessionId, turnId)} AND expires_at > now()
  `, "objects");
  return Boolean(row);
}

export async function hasSlackReview(session: { id: string; auth: MemberAuth }, turnId?: string) {
  if (session.auth.current?.authenticator !== "waka-slack" || !session.id || !turnId) return false;
  const scope = memberScope(session.auth);
  return !!scope && isExternalSlackTurn(scope.orgId, session.id, turnId);
}

async function clearExternalSlackTurn(orgId: string, sessionId: string, turnId: string) {
  await db.execute(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${turnPrefix(orgId)} AND cache_key = ${turnKey(sessionId, turnId)}
  `);
}

// Staged items retain the requester until a Review owns them, including turns that never settle.
async function stage(prefix: string, sessionId: string, turnId: string, item: FileRef | DocRef, userId: string) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${prefix}, ${turnKey(sessionId, turnId)}, ${JSON.stringify([{ ...item, userId }])}, ${expires()})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE
    SET value = (chat_state_cache.value::jsonb || EXCLUDED.value::jsonb)::text, expires_at = EXCLUDED.expires_at
  `);
}

export function stageSlackDoc(orgId: string, sessionId: string, turnId: string, doc: DocRef, userId: string) {
  return stage(docPrefix(orgId), sessionId, turnId, doc, userId);
}

export async function stageSlackFile(
  orgId: string, sessionId: string, turnId: string, upload: { filename: string; data: Uint8Array }, signal: AbortSignal, userId: string,
) {
  const blobs = workspaceBlobStore(process.env, orgId);
  const key = `${orgId}/slack-external-review/${randomUUID()}`;
  try {
    await blobs.put(key, upload.data);
    signal.throwIfAborted();
    await stage(filePrefix(orgId), sessionId, turnId, { key, filename: upload.filename }, userId);
  } catch (error) {
    await blobs.delete(key);
    throw error;
  }
}

async function takeStaged(orgId: string, sessionId: string, turnId: string) {
  const rows = await db.execute<{ key_prefix: string; value: string }>(sql`
    DELETE FROM chat_state_cache WHERE key_prefix IN (${filePrefix(orgId)}, ${docPrefix(orgId)})
      AND cache_key = ${turnKey(sessionId, turnId)} RETURNING key_prefix, value
  `, "objects");
  const staged: Pick<Review, "files" | "docs"> = { files: [], docs: [] };
  for (const row of rows) {
    if (row.key_prefix === filePrefix(orgId)) staged.files = JSON.parse(row.value);
    else staged.docs = JSON.parse(row.value);
  }
  return staged;
}

async function removeDocs(orgId: string, userId: string, docs: DocRef[]) {
  const blobs = workspaceBlobStore(process.env, orgId);
  for (const doc of docs) {
    try {
      // Unapproved staged Docs stay team-only; clean them up even if the requester already left the team.
      const [deleted] = await db.delete(tables.doc).where(and(
        eq(tables.doc.id, doc.id),
        eq(tables.doc.organizationId, orgId),
        eq(tables.doc.createdByUserId, userId),
        eq(tables.doc.visibility, "team"),
      )).returning({ id: tables.doc.id });
      if (deleted) await deletePrefixObjects(blobs.objects(), `${orgId}/docs/${doc.id}/`).catch(() => undefined);
    } catch {
      console.warn("Slack review Doc cleanup failed");
    }
  }
}

async function removeFiles(orgId: string, files: FileRef[]) {
  for (const file of files) {
    try {
      await workspaceBlobStore(process.env, orgId).delete(file.key);
    } catch {
      console.warn("Slack review blob cleanup failed");
    }
  }
}

function slackApi(token: string) {
  return { token, fetch: fetchSlack, unfurlLinks: false, unfurlMedia: false };
}

async function cleanup(review: Review, api?: SlackApiOptions, approved = false) {
  if (!approved) await removeDocs(review.orgId, review.userId, review.docs ?? []);
  await removeFiles(review.orgId, review.files);
  if (!api) return;
  const { assertSlackOk, callSlackApi, deleteSlackMessage } = await import("@chat-adapter/slack/api");
  for (const file of review.previews) {
    await callSlackApi("files.delete", { file }, api).then(result => assertSlackOk("files.delete", result))
      .catch(() => console.warn("Slack review file cleanup failed"));
  }
  for (const ts of review.messages) {
    await deleteSlackMessage({ ...api, channel: review.dmChannelId, ts })
      .catch(() => console.warn("Slack review message cleanup failed"));
  }
}

async function discardReview(review: Review) {
  const connection = await slackConnectionForTeam(review.teamId).catch(() => null);
  await cleanup(review, connection?.id === review.connectionId ? slackApi(connection.botToken) : undefined);
}

async function clearReviews(orgId: string, filter: SQL) {
  const rows = await db.execute<{ key_prefix: string; value: string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix IN (${filePrefix(orgId)}, ${docPrefix(orgId)}, ${reviewPrefix(orgId)}, ${turnPrefix(orgId)})
      AND ${filter} RETURNING key_prefix, value
  `, "objects");
  for (const row of rows) {
    if (row.key_prefix === turnPrefix(orgId)) continue;
    if (row.key_prefix === filePrefix(orgId)) await removeFiles(orgId, JSON.parse(row.value));
    else if (row.key_prefix === docPrefix(orgId)) {
      const docs: (DocRef & { userId: string })[] = JSON.parse(row.value);
      await removeDocs(orgId, docs[0].userId, docs);
    } else await discardReview(JSON.parse(row.value));
  }
}

export function clearOrgSlackReviews(orgId: string) {
  return clearReviews(orgId, sql`true`);
}

export function clearMemberSlackReviews(orgId: string, userId: string) {
  return clearReviews(orgId, sql`CASE
    WHEN key_prefix IN (${filePrefix(orgId)}, ${docPrefix(orgId)}) THEN value::jsonb -> 0 ->> 'userId'
    WHEN key_prefix IN (${reviewPrefix(orgId)}, ${turnPrefix(orgId)}) THEN value::jsonb ->> 'userId'
  END = ${userId}`);
}

// Reclaim abandoned previews on the next review or action in this workspace.
function expireReviews(orgId: string) {
  return clearReviews(orgId, sql`expires_at <= now()`);
}

async function saveReview(id: string, review: Review, expiresAt = expires()) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${reviewPrefix(review.orgId)}, ${id}, ${JSON.stringify(review)}, ${expiresAt})
  `);
}

// Slack limits all Markdown blocks in one message to 12,000 characters combined.
function chunks(text: string) {
  const parts: string[] = [];
  while (text.length > 12_000) {
    let end = text.lastIndexOf("\n", 11_999) + 1;
    if (end < 6_000) end = text.lastIndexOf(" ", 11_999) + 1;
    if (end < 6_000) end = /[\uD800-\uDBFF]/.test(text[11_999]) ? 11_999 : 12_000;
    parts.push(text.slice(0, end));
    text = text.slice(end);
  }
  if (text) parts.push(text);
  return parts;
}

// Use the same Markdown for the preview and delivery, even when the model omitted a link or all text.
function replyParts(review: Review, publicOrigin?: string | null) {
  // Keep the stored draft and its team links intact in case posting fails and the requester retries.
  let text = review.text;
  const docs = publicOrigin ? review.docs.map(doc => {
    const url = publicOrigin + docReaderPath(doc.id);
    text = text.replaceAll(doc.url, () => url);
    return { ...doc, url };
  }) : review.docs;
  const links = docs.filter(doc => !text.includes(doc.url))
    .map(doc => `[${doc.title.replace(/[\\[\]<>]/g, "\\$&")}](${doc.url})`);
  return chunks(linkifySlackMarkdown([text, ...links].filter(Boolean).join("\n\n")));
}

async function upload(api: SlackApiOptions, orgId: string, file: FileRef, channelId: string, threadTs?: string) {
  const data = await workspaceBlobStore(process.env, orgId).get(file.key);
  if (!data) throw new Error("Slack review file unavailable");
  const { uploadSlackFiles } = await import("@chat-adapter/slack/api");
  const { fileIds, raw } = await uploadSlackFiles([{ filename: file.filename, data }], { ...api, channelId, threadTs });
  const id = Array.isArray(raw.files) && record(raw.files[0])?.id;
  return typeof id === "string" && id ? id : fileIds[0];
}

// Keep both lookups optional and bounded. Only the stored channel and thread IDs control delivery.
async function reviewDestination(review: Review, api: SlackApiOptions) {
  const channel = review.channelId;
  if (channel.startsWith("D")) return {};
  const { callSlackApi } = await import("@chat-adapter/slack/api");
  const signal = AbortSignal.timeout(2_000);
  const options: SlackApiOptions = { ...api, fetch: (input, init) => fetchSlack(input, { ...init, signal }) };
  const [info, link] = await Promise.all([
    callSlackApi("conversations.info", { channel }, options).catch(() => null),
    callSlackApi("chat.getPermalink", { channel, message_ts: review.threadTs }, options).catch(() => null),
  ]);
  const name = info?.ok && record(info.channel)?.name;
  const url = link?.ok && link.permalink;
  return {
    name: typeof name === "string" ? name.trim() : undefined,
    permalink: typeof url === "string" && /^https:\/\/[^\s<>|]+$/.test(url) && url.length <= 2_048 ? url : undefined,
  };
}

async function preview(id: string, review: Review, api: SlackApiOptions): Promise<boolean> {
  const { deleteSlackMessage, postSlackMessage } = await import("@chat-adapter/slack/api");
  const labels = copy[review.locale];
  const upgraded = await isSlackExternalPermissionsEnabled({ team: { id: review.orgId } }) ||
    await isSlackExternalUxEnabled({ team: { id: review.orgId }, user: { id: review.userId } });
  const { name, permalink } = upgraded ? await reviewDestination(review, api) : {};
  const warning = upgraded
    ? (review.docs.length ? labels.docWarning + " " : "") + labels.warning(review.channelId, permalink)
    : (review.docs.length ? labels.legacyDocWarning : labels.legacyWarning)(review.channelId);
  const label = upgraded ? labels.post(name) : labels.legacyPost;
  const postLabel = label.length <= 75 ? label : label.slice(0, 74).replace(/[\uD800-\uDBFF]$/, "") + "…";
  const notice = { type: "section", text: { type: "mrkdwn", text: warning } };
  const controls = { type: "actions", elements: [
    { type: "button", action_id: SLACK_EXT_REVIEW_POST_ACTION_ID, style: "primary", text: { type: "plain_text", text: postLabel }, value: id },
    { type: "button", action_id: SLACK_EXT_REVIEW_REJECT_ACTION_ID, style: "danger", text: { type: "plain_text", text: labels.reject }, value: id },
  ] };
  async function post(blocks: object[]) {
    const message = await postSlackMessage({ ...api, channel: review.slackUserId, blocks, text: warning });
    if (!message.channel?.startsWith("D") || !message.id || (review.dmChannelId && review.dmChannelId !== message.channel)) {
      throw new Error("Slack did not return the review DM");
    }
    review.dmChannelId = message.channel;
    review.messages.push(message.id);
  }

  const parts = replyParts(review);

  // When conversation metadata scopes are missing, a 1:1 DM with Waka resolves to audience="unknown".
  // Posting to the requester's user ID lets Slack confirm their own DM channel using only chat:write.
  if (review.channelId.startsWith("D")) {
    if (parts.length) {
      const first = await postSlackMessage({ ...api, channel: review.slackUserId, threadTs: review.threadTs, markdownText: parts[0] });
      if (!first.channel?.startsWith("D") || !first.id) throw new Error("Slack did not return the review DM");
      review.dmChannelId = first.channel;
      review.messages.push(first.id);
      if (first.channel === review.channelId) {
        for (const markdownText of parts.slice(1)) {
          const extra = await postSlackMessage({ ...api, channel: review.channelId, threadTs: review.threadTs, markdownText });
          if (extra.id) review.messages.push(extra.id);
        }
        for (const file of review.files) {
          review.previews.push(await upload(api, review.orgId, file, review.channelId, review.threadTs));
        }
        return false;
      }
      for (const file of review.files) {
        review.previews.push(await upload(api, review.orgId, file, review.dmChannelId));
      }
      for (const [index, text] of parts.slice(1).entries()) {
        await post([
          { type: "markdown", text },
          ...(index === parts.length - 2 ? [notice, controls] : []),
        ]);
      }
      if (parts.length === 1) await post([notice, controls]);
      return true;
    }
    if (review.files.length) {
      await post([{ type: "section", text: { type: "mrkdwn", text: `<#${review.channelId}>` } }]);
      if (review.dmChannelId === review.channelId) {
        for (const file of review.files) {
          review.previews.push(await upload(api, review.orgId, file, review.channelId, review.threadTs));
        }
        const probe = review.messages.shift();
        if (probe) {
          await deleteSlackMessage({ ...api, channel: review.dmChannelId, ts: probe })
            .catch(() => console.warn("Slack review probe cleanup failed"));
        }
        return false;
      }
      for (const file of review.files) {
        review.previews.push(await upload(api, review.orgId, file, review.dmChannelId));
      }
      await post([notice, controls]);
      return true;
    }
    return false;
  }

  // Only expose controls once all previews are available. A user ID opens the DM with chat:write.
  if (review.files.length) {
    await post([{ type: "section", text: { type: "mrkdwn", text: `<#${review.channelId}>` } }]);
    for (const file of review.files) {
      review.previews.push(await upload(api, review.orgId, file, review.dmChannelId));
    }
  }
  if (!parts.length) parts.push("");
  for (const [index, text] of parts.entries()) {
    await post([
      ...(text ? [{ type: "markdown", text }] : []),
      ...(index === parts.length - 1 ? [notice, controls] : []),
    ]);
  }
  return true;
}

export async function privateSlackNotice(ctx: Context, text: string | null) {
  const user = (ctx.session.auth.current ?? ctx.session.auth.initiator)?.attributes.slackUserId;
  if (text && typeof user === "string") {
    await ctx.channel.thread.postEphemeral(user, { text }).catch(() => console.warn("Slack private notice failed"));
  }
}

export async function reviewSlackReply(ctx: Context, turnId: string, text = "", recipient?: SlackReviewRecipient) {
  const scope = memberScope(ctx.session.auth);
  const attrs = ctx.session.auth.current?.attributes;
  if (!scope || !attrs) return;
  const { orgId } = scope;
  const { userId, memberId } = recipient ?? scope;
  let staged: Pick<Review, "files" | "docs"> = { files: [], docs: [] };
  let review: Review | undefined;
  let api: SlackApiOptions | undefined;
  let locale: Locale = "en";
  try {
    staged = await takeStaged(orgId, ctx.session.id, turnId);
    if (!text && !staged.files.length && !staged.docs.length) return;
    const { slackTeamId: teamId } = attrs;
    const slackUserId = recipient?.slackUserId ?? attrs.slackUserId;
    const thread = recipient ? attrs.threadId : attrs.slackThreadId;
    if (recipient && (!attrs.scheduledOccurrenceId || attrs.scheduledRecipientMemberId !== recipient.memberId)) {
      throw new Error("Slack review recipient unavailable");
    }
    const { channelId, threadTs } = ctx.channel.slack;
    if (!userId || !memberId || typeof teamId !== "string" || typeof slackUserId !== "string" ||
        !/^[UW][A-Z0-9]+$/.test(slackUserId) || !channelId || !threadTs ||
        teamId !== ctx.channel.state.installationTeamId || thread !== `${channelId}:${threadTs}`) {
      throw new Error("Slack review recipient unavailable");
    }
    locale = await memberLocale(userId);
    const connection = await slackConnectionForTeam(teamId, true);
    if (connection?.organizationId !== orgId) throw new Error("Slack workspace disconnected");
    api = slackApi(connection.botToken);
    review = { connectionId: connection.id, orgId, memberId, userId, teamId, slackUserId, channelId, threadTs,
      text, ...staged, locale, dmChannelId: "", messages: [], previews: [] };
    const id = randomUUID();
    if (!await preview(id, review, api)) {
      await removeFiles(orgId, review.files);
      return;
    }
    await saveReview(id, review);
    ctx.waitUntil(expireReviews(orgId).catch(() => console.warn("Slack review expiry failed")));
    return id;
  } catch {
    // Never let Eve's undelivered-reply fallback post into the original room.
    if (review) await cleanup(review, api);
    else {
      await removeFiles(orgId, staged.files);
      if (userId) await removeDocs(orgId, userId, staged.docs);
    }
    if (recipient) throw new Error("slack_preview_failed");
    await privateSlackNotice(ctx, copy[locale].failed);
  }
}

export async function discardSlackTurn(ctx: Context, turnId: string, reviewId?: string) {
  const scope = memberScope({ current: ctx.session.auth.current ?? ctx.session.auth.initiator });
  if (!scope) return;
  const { orgId, userId } = scope;
  await clearExternalSlackTurn(orgId, ctx.session.id, turnId);
  const { files, docs } = await takeStaged(orgId, ctx.session.id, turnId);
  await removeFiles(orgId, files);
  if (userId) await removeDocs(orgId, userId, docs);
  if (!reviewId) return;
  const [row] = await db.execute<{ value: string }>(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${reviewPrefix(orgId)} AND cache_key = ${reviewId} RETURNING value
  `, "objects");
  if (row) await discardReview(JSON.parse(row.value));
}

export async function handleSlackReviewAction(id: string, action: string, requester: string, team: string) {
  const connection = slackWebhookContext.getStore()?.connection;
  if (!connection || connection.slackTeamId !== team) return;
  const api = slackApi(connection.botToken);
  const prefix = reviewPrefix(connection.organizationId);
  const [pending] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${prefix} AND cache_key = ${id} AND expires_at > now()
  `, "objects");
  if (!pending) return expireReviews(connection.organizationId);
  const review: Review = JSON.parse(pending.value);
  review.docs ??= []; // Cards issued before Doc review still have up to 24 hours to run.
  if (review.connectionId !== connection.id || review.teamId !== team || review.slackUserId !== requester) return;
  const policy = await resolveSlackChannelPolicy(review.orgId, team, review.channelId);
  if (action === SLACK_EXT_REVIEW_POST_ACTION_ID && policy.enabled && !policy.workspaceAllowExternal) {
    const room = await readSlackRoom(connection.botToken, review.channelId);
    if (room.audience === "external" || room.audience === "unknown") return;
  }
  const member = await resolveSlackMember(requester, team, false, policy.enabled ? true : "fresh");
  if (member?.memberId !== review.memberId || member.orgId !== review.orgId || member.userId !== review.userId) return;

  const [claimed] = await db.execute<{ value: string; expires: string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${prefix} AND cache_key = ${id} AND expires_at > now() AND value = ${pending.value}
    RETURNING value, expires_at::text AS expires
  `, "objects");
  if (!claimed) return;
  if (action === SLACK_EXT_REVIEW_POST_ACTION_ID) {
    const { postSlackMessage } = await import("@chat-adapter/slack/api");
    const actor = { organizationId: review.orgId, userId: review.userId };
    const published: DocRef[] = [];
    let delivered = false;
    try {
      for (const doc of review.docs) {
        await updateDoc(actor, doc.id, { visibility: "public" });
        published.push(doc);
      }
      for (const markdownText of replyParts(review, docsPublicOrigin())) {
        await postSlackMessage({ ...api, channel: review.channelId, threadTs: review.threadTs, markdownText });
        delivered = true;
      }
      for (const file of review.files) {
        await upload(api, review.orgId, file, review.channelId, review.threadTs);
        delivered = true;
      }
    } catch {
      if (!delivered) {
        for (const doc of published) {
          await updateDoc(actor, doc.id, { visibility: "team" }).catch(() => console.warn("Slack review Doc rollback failed"));
        }
      }
      const labels = copy[review.locale];
      const notice = await postSlackMessage({ ...api, channel: review.dmChannelId, text: delivered ? labels.partial : labels.retry })
        .catch(() => undefined);
      if (!delivered) {
        if (notice?.id) review.messages.push(notice.id);
        await saveReview(id, review, claimed.expires);
        return;
      }
    }
  }
  await cleanup(review, api, action === SLACK_EXT_REVIEW_POST_ACTION_ID);
}
