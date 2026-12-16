import { randomBytes, randomUUID } from "node:crypto";
import { db, updateDoc } from "@waka/db";
import { sql } from "drizzle-orm";
import type { ChannelEventContext } from "eve/channels";
import type { DiscordAnswerInteraction, DiscordEventContext } from "eve/channels/discord";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { resolveDiscordChannelPolicy } from "../../lib/discord-channel-policy";
import { discordConnectionForGuild, removeDiscordReviewFiles } from "../../lib/discord-connection";
import { docsPublicOrigin } from "../../lib/docs-origin";
import { docReaderPath } from "../../lib/doc-path";
import type { Locale } from "../../lib/locale";
import { memberLocale } from "./connector-sign-in";
import { discordDestination, discordDm, discordMessage, uploadDiscordFile } from "./discord-api";
import { currentDiscordLink, type DiscordReviewRecipient } from "./discord-auth";
import { memberScope, type MemberAuth } from "./tool-support";

export const DISCORD_EXT_REVIEW_POST_ACTION_ID = "waka_discord_ext_review_post";
export const DISCORD_EXT_REVIEW_REJECT_ACTION_ID = "waka_discord_ext_review_reject";

type Context = ChannelEventContext<DiscordEventContext>;
type FileRef = { key: string; filename: string };
type DocRef = { id: string; title: string; url: string };
type Staged = { files: FileRef[]; docs: DocRef[] };
type Review = Staged & DiscordReviewRecipient & {
  orgId: string; connectionId: string; guildId: string; channelId: string; target: string;
  locale: Locale; text: string; dm: string; messageId: string; boundAt?: string;
};

const copy = {
  en: {
    sent: "Check your DMs to review the draft.", title: "Review before posting", post: "Post to", reject: "Reject", approved: "Approved", rejected: "Rejected",
    docs: "Approval makes these Docs public to anyone with the link.",
    failed: "I couldn't send the preview. Nothing was posted.", partial: "Delivery failed or was incomplete. Check the channel before trying again.",
  },
  zh: {
    sent: "请在私信中审核草稿。", title: "发送前预览", post: "发送到", reject: "拒绝", approved: "已批准", rejected: "已拒绝",
    docs: "批准后，任何有链接的人都能查看这些文档。",
    failed: "预览发送失败，频道里没有发布任何内容。", partial: "发送失败或只发出了一部分，请先检查频道。",
  },
  "pt-BR": {
    sent: "Confira a prévia nas mensagens diretas.", title: "Revise antes de publicar", post: "Publicar em", reject: "Rejeitar", approved: "Aprovado", rejected: "Rejeitado",
    docs: "Ao aprovar, qualquer pessoa com o link poderá ler estes documentos.",
    failed: "Não foi possível enviar a prévia. Nada foi publicado.", partial: "Falha ou entrega parcial. Confira o canal antes de tentar novamente.",
  },
  de: {
    sent: "Prüfen Sie den Entwurf in Ihren Direktnachrichten.", title: "Vor dem Senden prüfen", post: "Senden an", reject: "Ablehnen", approved: "Genehmigt", rejected: "Abgelehnt",
    docs: "Nach der Freigabe kann jeder mit dem Link diese Dokumente lesen.",
    failed: "Die Vorschau konnte nicht gesendet werden. Es wurde nichts veröffentlicht.", partial: "Die Zustellung ist fehlgeschlagen oder unvollständig. Prüfen Sie zuerst den Kanal.",
  },
};

const prefix = (orgId: string) => `openwaka:discord-review:${orgId}`;
const turnPrefix = (orgId: string) => `openwaka:discord-review-turn:${orgId}`;
const turnKey = (session: string, turn: string) => JSON.stringify([session, turn]);

// Append concurrently staged artifacts without losing a parallel tool's result.
async function stage(orgId: string, session: string, turn: string, userId: string | null, file?: FileRef, doc?: DocRef) {
  const value = JSON.stringify({ userId, files: file ? [file] : [], docs: doc ? [doc] : [] });
  const rows = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${turnPrefix(orgId)}, ${turnKey(session, turn)}, ${value}, now() + interval '24 hours')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = jsonb_build_object(
      'userId', excluded.value::jsonb -> 'userId',
      'files', (chat_state_cache.value::jsonb -> 'files') || (excluded.value::jsonb -> 'files'),
      'docs', (chat_state_cache.value::jsonb -> 'docs') || (excluded.value::jsonb -> 'docs')
    )::text, expires_at = excluded.expires_at
    WHERE chat_state_cache.value::jsonb -> 'userId' = excluded.value::jsonb -> 'userId'
    RETURNING 1
  `, "objects");
  if (!rows.length) throw new Error("Discord reviewer changed");
}

export function markExternalDiscordTurn(orgId: string, session: string, turn: string, userId: string | null) {
  return stage(orgId, session, turn, userId);
}

export async function isExternalDiscordTurn(orgId: string, session: string, turn: string) {
  const rows = await db.execute(sql`SELECT 1 FROM chat_state_cache WHERE key_prefix = ${turnPrefix(orgId)}
    AND cache_key = ${turnKey(session, turn)} AND expires_at > now()`, "objects");
  return rows.length > 0;
}

export async function hasDiscordReview(session: { id: string; auth: MemberAuth }, turnId?: string) {
  const scope = memberScope(session.auth);
  return session.auth.current?.authenticator === "waka-discord" && !!scope && !!session.id && !!turnId &&
    isExternalDiscordTurn(scope.orgId, session.id, turnId);
}

export function stageDiscordDoc(orgId: string, session: string, turn: string, doc: DocRef, userId: string) {
  return stage(orgId, session, turn, userId, undefined, doc);
}

export async function stageDiscordFile(
  orgId: string, session: string, turn: string, upload: { filename: string; data: Uint8Array }, signal: AbortSignal, userId: string,
) {
  const blobs = workspaceBlobStore(process.env, orgId);
  const key = `${orgId}/discord-external-review/${randomUUID()}`;
  try {
    await blobs.put(key, upload.data);
    signal.throwIfAborted();
    await stage(orgId, session, turn, userId, { key, filename: upload.filename });
  } catch (error) {
    await blobs.delete(key);
    throw error;
  }
}

async function take(prefix: string, key: string) {
  const [row] = await db.execute<{ value: string }>(sql`DELETE FROM chat_state_cache
    WHERE key_prefix = ${prefix} AND cache_key = ${key} RETURNING value`, "objects");
  return row ? JSON.parse(row.value) as Staged & { userId: string } : undefined;
}

async function removeFiles(orgId: string, files: FileRef[]) {
  for (const file of files) {
    await workspaceBlobStore(process.env, orgId).delete(file.key).catch(() => console.warn("Discord review blob cleanup failed"));
  }
}

async function expireReviews(orgId: string) {
  const rows = await db.execute<{ value: string }>(sql`DELETE FROM chat_state_cache
    WHERE key_prefix IN (${prefix(orgId)}, ${turnPrefix(orgId)}) AND expires_at <= now() RETURNING value`, "objects");
  await removeDiscordReviewFiles(orgId, rows);
}

export async function discardDiscordTurn(ctx: Context, turnId: string, reviewId?: string) {
  const scope = memberScope({ current: ctx.session.auth.current ?? ctx.session.auth.initiator });
  if (!scope) return;
  const { orgId } = scope;
  const staged = await take(turnPrefix(orgId), turnKey(ctx.session.id, turnId));
  if (staged) await removeFiles(orgId, staged.files);
  if (reviewId) {
    const pending = await take(prefix(orgId), reviewId);
    if (pending) await removeFiles(orgId, pending.files);
  }
}

function parts(review: Review, origin?: string | null) {
  let text = review.text;
  for (const doc of review.docs) {
    const url = origin ? origin + docReaderPath(doc.id) : doc.url;
    if (origin) text = text.replaceAll(doc.url, () => url);
    if (!text.includes(url)) text += `\n\n[${doc.title.replace(/[[\]]/g, "\\$&")}](${url})`;
  }
  const result: string[] = [];
  while (text.length > 2000) {
    let n = text.lastIndexOf("\n", 1999) + 1;
    if (n < 1000) n = text.lastIndexOf(" ", 1999) + 1;
    if (n < 1000) n = /[\uD800-\uDBFF]/.test(text[1999]) ? 1999 : 2000;
    if (text.slice(0, n).trim()) result.push(text.slice(0, n));
    text = text.slice(n);
  }
  if (text.trim()) result.push(text);
  return result;
}

async function uploadFiles(review: Review, channelId: string) {
  for (const { key, filename } of review.files) {
    const data = await workspaceBlobStore(process.env, review.orgId).get(key);
    if (!data) throw new Error("Discord review file unavailable");
    await uploadDiscordFile(channelId, { data, filename });
  }
}

// Eve only calls onAnswers for its encoded component IDs. Keep the complete ID under Discord's 100-character limit.
function button(id: string, action: string, label: string, style: number) {
  return { type: 2, custom_id: "eve_input:" + JSON.stringify([id, action]), label: label.slice(0, 80).replace(/[\uD800-\uDBFF]$/, ""), style };
}

export async function reviewDiscordReply(ctx: Context, text: string, recipient?: DiscordReviewRecipient) {
  const { session, channel } = ctx;
  const scope = memberScope(session.auth);
  const attrs = session.auth.current?.attributes;
  if (!scope || !attrs) return;
  const { orgId } = scope;
  const { discordGuildId: guildId, discordChannelId: channelId, discordThreadId: target, discordBoundAt } = attrs;
  const staged = await take(turnPrefix(orgId), turnKey(session.id, session.turn.id));
  let locale: Locale = "en";
  let dm: string | undefined;
  try {
    if (!text && !staged?.files.length && !staged?.docs.length) return;
    if (!recipient || (staged && staged.userId !== recipient.userId) || recipient.discordUserId !== attrs.discordUserId ||
        (scope.memberId ?? attrs.scheduledRecipientMemberId) !== recipient.memberId ||
        typeof guildId !== "string" || typeof channelId !== "string" || typeof target !== "string" ||
        target !== channel.discord.channelId || guildId !== channel.discord.guildId) throw new Error("Discord review unavailable");
    const connection = await discordConnectionForGuild(guildId, true);
    if (connection?.organizationId !== orgId || !connection.allowExternalChannels ||
        (attrs.discordConnectionId && attrs.discordConnectionId !== connection.id)) throw new Error("Discord disconnected");
    const destination = await discordDestination(guildId, target);
    if (destination.channelId !== channelId) throw new Error("Discord channel mismatch");
    locale = await memberLocale(recipient.userId);
    dm = await discordDm(recipient.discordUserId);
    const id = guildId + ":" + randomBytes(16).toString("base64url");
    const review: Review = { ...recipient, orgId, guildId, channelId, target, connectionId: connection.id, text, dm, locale,
      boundAt: typeof discordBoundAt === "string" ? discordBoundAt : undefined,
      files: staged?.files ?? [], docs: staged?.docs ?? [], messageId: "" };
    const labels = copy[locale];
    await uploadFiles(review, dm);
    const chunks = parts(review);
    const description = chunks.pop();
    for (const part of chunks) await discordMessage(dm, { embeds: [{ description: part }] });
    review.messageId = await discordMessage(dm, {
      content: [`<#${target}>`, review.docs.length && labels.docs].filter(Boolean).join("\n"),
      embeds: [{ title: labels.title, description }],
      components: [{ type: 1, components: [
        button(id, DISCORD_EXT_REVIEW_POST_ACTION_ID, `${labels.post} #${destination.name}`, 3),
        button(id, DISCORD_EXT_REVIEW_REJECT_ACTION_ID, labels.reject, 4),
      ] }],
    });
    await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES (${prefix(orgId)}, ${id}, ${JSON.stringify(review)}, now() + interval '24 hours')`);
    if (channel.discord.interactionToken) {
      await channel.discord.editOriginalResponse({ content: labels.sent }).catch(() => undefined);
    }
    await expireReviews(orgId).catch(() => console.warn("Discord review expiry failed"));
    return id;
  } catch {
    if (staged) await removeFiles(orgId, staged.files);
    console.warn("Discord private review unavailable");
    const content = copy[locale].failed;
    if (channel.discord.interactionToken) await channel.discord.editOriginalResponse({ content, flags: 64 }).catch(() => undefined);
    else if (dm) await discordMessage(dm, { content }).catch(() => undefined);
  }
}

export async function handleDiscordReviewAction(interaction: DiscordAnswerInteraction) {
  if (interaction.type !== 3 || !interaction.customId.startsWith("eve_input:")) return false;
  const [id, action] = JSON.parse(interaction.customId.slice("eve_input:".length));
  const post = action === DISCORD_EXT_REVIEW_POST_ACTION_ID;
  if (!post && action !== DISCORD_EXT_REVIEW_REJECT_ACTION_ID) return false;
  if (interaction.guildId || typeof id !== "string") return true;
  const [guildId] = id.split(":");
  const connection = await discordConnectionForGuild(guildId, true);
  if (!connection) return true;
  const orgId = connection.organizationId;
  const [pending] = await db.execute<{ value: string }>(sql`SELECT value FROM chat_state_cache
    WHERE key_prefix = ${prefix(orgId)} AND cache_key = ${id} AND expires_at > now()`, "objects");
  if (!pending) {
    await expireReviews(orgId);
    return true;
  }
  const review: Review = JSON.parse(pending.value);
  if (review.orgId !== orgId || review.guildId !== guildId || review.connectionId !== connection.id ||
      review.discordUserId !== interaction.user.id || review.dm !== interaction.channelId ||
      review.messageId !== interaction.messageId) return true;

  const linked = await currentDiscordLink(orgId, review.memberId, review.discordUserId, review.boundAt);
  if (linked?.userId !== review.userId) return true;
  if (post) {
    const destination = await discordDestination(guildId, review.target, true);
    if (destination.channelId !== review.channelId) return true;
    const policy = await resolveDiscordChannelPolicy(orgId, guildId, review.channelId, destination.detectedScope);
    if (!policy.enabled || !policy.workspaceAllowExternal || !connection.allowExternalChannels) return true;
  }
  const claimed = await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${prefix(orgId)}
    AND cache_key = ${id} AND expires_at > now() AND value = ${pending.value} RETURNING 1`, "objects");
  if (!claimed.length) return true;

  const labels = copy[review.locale];
  let status = post ? labels.approved : labels.rejected;
  const actor = { organizationId: orgId, userId: review.userId };
  const published: DocRef[] = [];
  let delivered = false;
  try {
    if (post) {
      for (const doc of review.docs) {
        await updateDoc(actor, doc.id, { visibility: "public" });
        published.push(doc);
      }
      for (const content of parts(review, docsPublicOrigin())) {
        await discordMessage(review.target, { content });
        delivered = true;
      }
      await uploadFiles(review, review.target);
    }
  } catch {
    if (!delivered) for (const doc of published) {
      await updateDoc(actor, doc.id, { visibility: "team" }).catch(() => console.warn("Discord Doc rollback failed"));
    }
    status = labels.partial;
  } finally {
    await removeFiles(orgId, review.files);
    await discordMessage(review.dm, { content: status, components: [] }, review.messageId)
      .catch(() => console.warn("Discord review status edit failed"));
  }
  return true;
}
