import { randomUUID } from "node:crypto";
import type { SlackApiOptions } from "@chat-adapter/slack/api";
import { applyDocReview, db, deletePrefixObjects, DocError, eventSourceAllowsExternal, settleWaitingApproval, type ApprovalOutcome } from "@waka/db";
import { sql, type SQL } from "drizzle-orm";
import type { ChannelEventContext } from "eve/channels";
import type { SlackEventContext } from "eve/channels/slack";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { docsPublicOrigin } from "../../lib/docs-origin";
import { docReaderPath } from "../../lib/doc-path";
import { isSlackExternalPermissionsEnabled, isSlackExternalUxEnabled } from "../../lib/feature-flags";
import type { Locale } from "../../lib/locale";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { resolveSlackChannelPolicy, saveSlackChannelPolicies } from "../../lib/slack-channel-policy";
import { consoleUrl } from "../../lib/org-link";
import { resolveSlackBotToken, slackConnectionForTeam } from "../../lib/slack-connection";
import { saveWaitingApproval, SLACK_REVIEW_SESSION } from "../../lib/waiting-approvals";
import type { SlackReviewRecipient } from "./chat-audience";
import { memberLocale } from "./connector-sign-in";
import { deliverFinalReply } from "./final-reply";
import { slackDeliveryTarget } from "./slack-auth";
import { readSlackRoom, slackChannelMembers, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { slackPausedNotice } from "./slack-external-access";
import { slackTeamLocale } from "./slack-follow";
import { buildSlackReplyPayload, localSlackSources, slackMarkdownChunks, type SlackMentionLookup } from "./slack-markdown";
import { adminNames } from "./runtime-capabilities";
import { resolveSlackMember } from "./slack-member";
import { postSlackResponseNotice } from "./slack-sign-in";
import { fetchSlack, postSlackNotice, slackPermalink, slackWebhookContext, type SlackWebhookConnection } from "./slack-webhook";
import { slackChannelMentionLookup } from "./team-directory";
import { memberScope, record, type MemberAuth } from "./tool-support";
import { slackCardPlace } from "./waiting-approvals";

export const SLACK_EXT_REVIEW_POST_ACTION_ID = "waka_ext_review_post";
export const SLACK_EXT_REVIEW_REJECT_ACTION_ID = "waka_ext_review_reject";
export const SLACK_EXT_REVIEW_POST_AUTO_ACTION_ID = "waka_ext_review_post_auto";
export const SLACK_EXT_REVIEW_ACTION_IDS = new Set([
  SLACK_EXT_REVIEW_POST_ACTION_ID, SLACK_EXT_REVIEW_POST_AUTO_ACTION_ID, SLACK_EXT_REVIEW_REJECT_ACTION_ID,
]);

/** Ends the failure reason of a run whose text was saved without its files and Docs. */
export const ATTACHMENTS_LOST = " attachments_lost";

type Context = ChannelEventContext<SlackEventContext>;
type FileRef = { key: string; filename: string };
type DocRef = { id: string; title: string; version: number; visibility: string; url: string };
type Review = {
  eventRunId?: string;
  connectionId: string;
  orgId: string;
  memberId: string;
  userId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  threadTs: string; // Empty for a top-level channel post.
  post?: boolean; // An explicitly targeted post, including replies outside the original thread.
  attachmentsLost?: boolean; // A saved result sent again. Its files and Docs went with the draft that did not arrive.
  locale: Locale;
  text: string;
  files: FileRef[];
  docs: DocRef[];
  dmChannelId: string;
  messages: string[];
  card?: string; // The message with the buttons, which keeps the outcome. Missing on cards issued before it was recorded.
  previews: string[];
};

function reviewActor(review: Review, key: string) {
  return { orgId: review.orgId, userId: review.userId, key, source: "agent" as const };
}

const copy = {
  en: {
    legacyWarning: (channel: string) => `The thread in <#${channel}> may include external people. Review before posting.`,
    legacyDocWarning: (channel: string) => `Approval makes these Docs public. Anyone with the link can view them. Setall will post the links in <#${channel}>.`,
    newPost: (channel: string) => `Once you approve, Setall will publish a new post in <#${channel}>.`,
    legacyPost: "Post here",
    warning: (channel: string, link?: string) =>
      `Posts in <#${channel}>${link ? ` as a reply in <${link}|this thread>` : ""} once you approve.`,
    note: "External channels need a review by default, so internal info isn't shared by mistake.",
    docWarning: "Approval makes these Docs public. Anyone with the link can view them.",
    post: (name?: string) => name ? `Post to #${name}` : "Post to thread", reject: "Reject",
    failed: "I couldn't send the review to your DM. Nothing was posted. Please try again.",
    stale: "A Doc changed after the preview. Nothing was posted. Please request a fresh review.",
    retry: "I couldn't post the draft. You can retry from the review card.",
    attachmentsLost: "The attachments weren't saved. To get them, run the task again.",
    partial: "Only part of the draft was posted. Check the thread before sending anything else.",
    adminHint: (admins: string) => `To post directly, ask an admin (${admins}) to change it in Chat apps → Slack.`,
    valid: "Valid for 24 hours.",
    sent: (card?: string | null, channel?: string) => `I sent a draft to your DM with Setall. It's posted ${channel ? `in <#${channel}>` : "here"} only after you approve it.${card ? ` <${card}|Review it>` : ""}`,
    posted: (channel: string, link?: string | null) => `Posted in <#${channel}>${link ? ` · <${link}|View>` : ""}`,
    discarded: "Draft discarded. Nothing was posted.",
    expired: (thread?: string | null) => `This draft expired and wasn't posted.${thread ? ` <${thread}|Open the thread>` : ""}`,
    handled: "This draft was already handled or has expired.",
    automationOff: "Nothing was posted. The automation behind this draft is off or was changed. Turn it back on and press the button again, or reject the draft.",
    archived: (channel: string) => `Nothing was posted. <#${channel}> is archived.`,
    wakaMissing: (channel: string, botUserId: string) => `Nothing was posted. Setall isn't in <#${channel}>. Invite <@${botUserId}> there, then press the button again.`,
    memberMissing: (channel: string) => `Nothing was posted. You aren't in <#${channel}>. Join it, then press the button again.`,
    unverified: "Nothing was posted. Slack didn't confirm who can see this channel. Wait a minute, then press the button again.",
    paused: (notice: string) => `Nothing was posted. ${notice}`,
    postAuto: "Post and stop asking here",
    autoConfirmTitle: "Post directly from now on?",
    autoConfirm: (channel?: string) => `Setall will post replies and new messages in ${channel ? "#" + channel : "this channel"} without asking you first. Email, automations and paid lookups still need approval. You can switch back any time by telling Setall.`,
    autoConfirmYes: "Post directly", autoConfirmNo: "Cancel",
    autoOn: (channel: string, settings?: string) => `Posted. From now on Setall replies in <#${channel}> directly. To review replies first again, tell Setall in a DM, or change it in ${settings ? `<${settings}|Chat apps>` : "Chat apps"}.`,
    autoFailed: (settings?: string) => `Posted, but the channel setting didn't change. Setall will keep asking you first. Try again from ${settings ? `<${settings}|Chat apps>` : "Chat apps"}.`,
    autoNotAdmin: "Posted. Only team admins can turn on direct posting, so Setall will keep asking you first here.",
  },
  zh: {
    legacyWarning: (channel: string) => `<#${channel}> 的原消息串中可能有外部人员，请确认后再发送。`,
    legacyDocWarning: (channel: string) => `确认后，这些文档将公开，任何有链接的人都能查看。Setall 会把链接发到 <#${channel}> 的原消息串。`,
    newPost: (channel: string) => `确认后，Setall 会在 <#${channel}> 发布一条新消息。`,
    legacyPost: "发送到群里",
    warning: (channel: string, link?: string) =>
      `确认后将以回复形式发送到 <#${channel}> 的${link ? `<${link}|原消息串>` : "原消息串"}。`,
    note: "外部频道默认先确认，以防误发内部信息。",
    docWarning: "确认后，这些文档将公开，任何有链接的人都能查看。",
    post: (name?: string) => name ? `发送到 #${name}` : "发送到群里", reject: "拒绝",
    failed: "无法私信你审核草稿，群里没有发送任何内容。请重试。",
    stale: "文档在预览后有改动，未发送。请重新发起审核。",
    retry: "草稿发送失败，请在审核卡片上重试。",
    attachmentsLost: "附件没有保存，需要的话请重新运行任务。",
    partial: "草稿只发送了一部分。请先查看原消息串，再决定是否补发。",
    adminHint: (admins: string) => `想直接发送，请找管理员（${admins}）在「聊天应用 → Slack」里开启。`,
    valid: "24 小时内有效。",
    sent: (card?: string | null, channel?: string) => `草稿已发到你和 Setall 的私信，你确认后才会发到${channel ? ` <#${channel}>` : "这里"}。${card ? `<${card}|去确认>` : ""}`,
    posted: (channel: string, link?: string | null) => `已发到 <#${channel}>${link ? ` · <${link}|查看>` : ""}`,
    discarded: "已放弃这份草稿，没有发出。",
    expired: (thread?: string | null) => `草稿已过期，没有发出。${thread ? `<${thread}|查看原消息串>` : ""}`,
    handled: "这份草稿已处理或已过期。",
    automationOff: "没有发出。这份草稿来自的自动任务已停用或改过设置。重新启用后再点一次，或者点「拒绝」放弃草稿。",
    archived: (channel: string) => `没有发出。<#${channel}> 已归档。`,
    wakaMissing: (channel: string, botUserId: string) => `没有发出。Setall 不在 <#${channel}> 里。请先在频道里邀请 <@${botUserId}>，再点一次。`,
    memberMissing: (channel: string) => `没有发出。你不在 <#${channel}> 里。请先加入频道，再点一次。`,
    unverified: "没有发出。暂时没能向 Slack 确认谁能看到这个频道。请过一分钟再点一次。",
    paused: (notice: string) => `没有发出。${notice}`,
    postAuto: "发送，以后这个群直接发",
    autoConfirmTitle: "以后直接发送？",
    autoConfirm: (channel?: string) => `以后 Setall 在${channel ? " #" + channel + " " : "这个频道"}的回复和新消息都会直接发出，不再先给你确认。发邮件、自动任务、付费查询仍需批准。随时可以跟 Setall 说改回来。`,
    autoConfirmYes: "直接发送", autoConfirmNo: "取消",
    autoOn: (channel: string, settings?: string) => `已发送。以后 Setall 在 <#${channel}> 会直接回复。想改回先确认，私聊 Setall 说一声，或在${settings ? ` <${settings}|聊天应用> ` : "聊天应用里"}修改。`,
    autoFailed: (settings?: string) => `已发送，但频道设置没有改成功，Setall 仍会先给你确认。请在${settings ? ` <${settings}|聊天应用> ` : "聊天应用"}里再试一次。`,
    autoNotAdmin: "已发送。只有团队管理员能改成直接发送，所以这里 Setall 仍会先给你确认。",
  },
  "pt-BR": {
    legacyWarning: (channel: string) => `A conversa em <#${channel}> pode incluir pessoas externas. Revise antes de publicar.`,
    legacyDocWarning: (channel: string) => `Ao aprovar, você torna estes documentos públicos. Qualquer pessoa com o link poderá vê-los. A Setall publicará os links em <#${channel}>.`,
    newPost: (channel: string) => `Quando você aprovar, a Setall publicará uma nova mensagem em <#${channel}>.`,
    legacyPost: "Publicar aqui",
    warning: (channel: string, link?: string) =>
      `Ao aprovar, a Setall publica a resposta em <#${channel}>${link ? ` <${link}|nesta conversa>` : ""}.`,
    note: "Canais externos passam por revisão por padrão, para evitar compartilhar dados internos.",
    docWarning: "Ao aprovar, você torna estes documentos públicos. Qualquer pessoa com o link poderá vê-los.",
    post: (name?: string) => name ? `Publicar em #${name}` : "Publicar no canal", reject: "Rejeitar",
    failed: "Não consegui enviar a prévia por mensagem direta. Nada foi publicado. Tente de novo.",
    stale: "Um documento mudou após a prévia. Nada foi publicado. Peça uma nova revisão.",
    retry: "Não consegui publicar o rascunho. Tente novamente pelo cartão de revisão.",
    attachmentsLost: "Os anexos não foram salvos. Para obtê-los, execute a tarefa de novo.",
    partial: "Só parte do rascunho foi publicada. Confira a conversa antes de enviar mais conteúdo.",
    adminHint: (admins: string) => `Para publicar direto, peça a um admin (${admins}) que altere isso em Apps de mensagem → Slack.`,
    valid: "Válido por 24 horas.",
    sent: (card?: string | null, channel?: string) => `Enviei um rascunho para sua conversa direta com a Setall. Ele só será publicado ${channel ? `em <#${channel}>` : "aqui"} depois que você aprovar.${card ? ` <${card}|Revisar>` : ""}`,
    posted: (channel: string, link?: string | null) => `Publicado em <#${channel}>${link ? ` · <${link}|Ver>` : ""}`,
    discarded: "Rascunho descartado. Nada foi publicado.",
    expired: (thread?: string | null) => `Este rascunho expirou e não foi publicado.${thread ? ` <${thread}|Abrir a conversa>` : ""}`,
    handled: "Este rascunho já foi tratado ou expirou.",
    automationOff: "Nada foi publicado. A automação deste rascunho está desativada ou foi alterada. Ative-a de novo e clique outra vez, ou rejeite o rascunho.",
    archived: (channel: string) => `Nada foi publicado. <#${channel}> está arquivado.`,
    wakaMissing: (channel: string, botUserId: string) => `Nada foi publicado. A Setall não está em <#${channel}>. Convide <@${botUserId}> para o canal e clique de novo.`,
    memberMissing: (channel: string) => `Nada foi publicado. Você não está em <#${channel}>. Entre no canal e clique de novo.`,
    unverified: "Nada foi publicado. O Slack não confirmou quem pode ver este canal. Espere um minuto e clique de novo.",
    paused: (notice: string) => `Nada foi publicado. ${notice}`,
    postAuto: "Publicar e não perguntar mais aqui",
    autoConfirmTitle: "Publicar direto daqui em diante?",
    autoConfirm: (channel?: string) => `A Setall vai publicar respostas e novas mensagens ${channel ? "em #" + channel : "neste canal"} sem perguntar antes. E-mails, automações e consultas pagas ainda precisam de aprovação. Você pode voltar atrás a qualquer momento falando com a Setall.`,
    autoConfirmYes: "Publicar direto", autoConfirmNo: "Cancelar",
    autoOn: (channel: string, settings?: string) => `Publicado. Daqui em diante a Setall responde direto em <#${channel}>. Para voltar a revisar antes, peça à Setall por mensagem direta ou altere em ${settings ? `<${settings}|Apps de mensagem>` : "Apps de mensagem"}.`,
    autoFailed: (settings?: string) => `Publicado, mas a configuração do canal não mudou. A Setall continuará perguntando antes. Tente de novo em ${settings ? `<${settings}|Apps de mensagem>` : "Apps de mensagem"}.`,
    autoNotAdmin: "Publicado. Só admins da equipe podem ativar a publicação direta, então a Setall continuará perguntando antes aqui.",
  },
  de: {
    legacyWarning: (channel: string) => `Der Thread in <#${channel}> kann externe Personen enthalten. Prüfen Sie den Entwurf vor dem Veröffentlichen.`,
    legacyDocWarning: (channel: string) => `Mit der Freigabe werden diese Dokumente öffentlich. Jeder mit dem Link kann sie ansehen. Setall veröffentlicht die Links in <#${channel}>.`,
    newPost: (channel: string) => `Nach Ihrer Freigabe veröffentlicht Setall einen neuen Beitrag in <#${channel}>.`,
    legacyPost: "Hier veröffentlichen",
    warning: (channel: string, link?: string) =>
      `Wird nach Ihrer Freigabe in <#${channel}>${link ? ` als Antwort in <${link}|diesem Thread>` : ""} veröffentlicht.`,
    note: "Externe Kanäle werden standardmäßig vorher geprüft, damit keine internen Daten geteilt werden.",
    docWarning: "Mit der Freigabe werden diese Dokumente öffentlich. Jeder mit dem Link kann sie ansehen.",
    post: (name?: string) => name ? `In #${name} veröffentlichen` : "Im Thread veröffentlichen", reject: "Ablehnen",
    failed: "Ich konnte den Entwurf nicht zur Prüfung per Direktnachricht senden. Es wurde nichts veröffentlicht. Bitte versuchen Sie es erneut.",
    stale: "Ein Dokument wurde seit der Vorschau geändert. Es wurde nichts gepostet. Bitte fordern Sie eine neue Prüfung an.",
    retry: "Ich konnte den Entwurf nicht veröffentlichen. Sie können es über die Vorschaukarte erneut versuchen.",
    attachmentsLost: "Die Anhänge wurden nicht gespeichert. Um sie zu erhalten, führen Sie die Aufgabe erneut aus.",
    partial: "Nur ein Teil des Entwurfs wurde veröffentlicht. Prüfen Sie den Thread, bevor Sie weitere Inhalte senden.",
    adminHint: (admins: string) => `Für direktes Posten einen Admin (${admins}) bitten, es unter Chat-Apps → Slack zu ändern.`,
    valid: "24 Stunden gültig.",
    sent: (card?: string | null, channel?: string) => `Ich habe Ihnen einen Entwurf per Direktnachricht geschickt. Er wird ${channel ? `in <#${channel}>` : "hier"} erst nach Ihrer Freigabe veröffentlicht.${card ? ` <${card}|Jetzt prüfen>` : ""}`,
    posted: (channel: string, link?: string | null) => `In <#${channel}> veröffentlicht${link ? ` · <${link}|Ansehen>` : ""}`,
    discarded: "Entwurf verworfen. Es wurde nichts veröffentlicht.",
    expired: (thread?: string | null) => `Dieser Entwurf ist abgelaufen und wurde nicht veröffentlicht.${thread ? ` <${thread}|Thread öffnen>` : ""}`,
    handled: "Dieser Entwurf wurde bereits bearbeitet oder ist abgelaufen.",
    automationOff: "Es wurde nichts veröffentlicht. Die Automatisierung zu diesem Entwurf ist ausgeschaltet oder wurde geändert. Schalten Sie sie wieder ein und klicken Sie erneut, oder lehnen Sie den Entwurf ab.",
    archived: (channel: string) => `Es wurde nichts veröffentlicht. <#${channel}> ist archiviert.`,
    wakaMissing: (channel: string, botUserId: string) => `Es wurde nichts veröffentlicht. Setall ist nicht in <#${channel}>. Laden Sie <@${botUserId}> dort ein und klicken Sie erneut.`,
    memberMissing: (channel: string) => `Es wurde nichts veröffentlicht. Sie sind nicht in <#${channel}>. Treten Sie dem Kanal bei und klicken Sie erneut.`,
    unverified: "Es wurde nichts veröffentlicht. Slack hat nicht bestätigt, wer diesen Kanal sehen kann. Warten Sie eine Minute und klicken Sie erneut.",
    paused: (notice: string) => `Es wurde nichts veröffentlicht. ${notice}`,
    postAuto: "Posten und hier nicht mehr fragen",
    autoConfirmTitle: "Ab jetzt direkt posten?",
    autoConfirm: (channel?: string) => `Setall postet Antworten und neue Nachrichten ${channel ? "in #" + channel : "in diesem Kanal"} ohne vorherige Rückfrage. E-Mails, Automatisierungen und kostenpflichtige Abfragen brauchen weiter eine Freigabe. Sie können das jederzeit bei Setall zurückstellen.`,
    autoConfirmYes: "Direkt posten", autoConfirmNo: "Abbrechen",
    autoOn: (channel: string, settings?: string) => `Gepostet. Ab jetzt antwortet Setall in <#${channel}> direkt. Um Antworten wieder vorher zu prüfen, sagen Sie es Setall per Direktnachricht oder ändern Sie es unter ${settings ? `<${settings}|Chat-Apps>` : "Chat-Apps"}.`,
    autoFailed: (settings?: string) => `Gepostet, aber die Kanaleinstellung wurde nicht geändert. Setall fragt weiterhin vorher. Versuchen Sie es unter ${settings ? `<${settings}|Chat-Apps>` : "Chat-Apps"} erneut.`,
    autoNotAdmin: "Gepostet. Nur Team-Admins können direktes Posten einschalten, daher fragt Setall hier weiterhin vorher.",
  },
};

const FILE_PREFIX = "openwaka:slack-review-files:";
const DOC_PREFIX = "openwaka:slack-review-docs:";
const REVIEW_PREFIX = "openwaka:slack-review:";
const TURN_PREFIX = "openwaka:slack-review-turn:";
const REVIEW_PREFIXES = [FILE_PREFIX, DOC_PREFIX, REVIEW_PREFIX, TURN_PREFIX];
const filePrefix = (orgId: string) => FILE_PREFIX + orgId;
const docPrefix = (orgId: string) => DOC_PREFIX + orgId;
const reviewPrefix = (orgId: string) => REVIEW_PREFIX + orgId;
const turnPrefix = (orgId: string) => TURN_PREFIX + orgId;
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
  if (!docs.length) return;
  const blobs = workspaceBlobStore(process.env, orgId);
  try {
    const deleted = await applyDocReview({ organizationId: orgId, userId }, docs, "discard");
    for (const id of deleted) await deletePrefixObjects(blobs.objects(), `${orgId}/docs/${id}/`);
  } catch {
    console.warn("Slack review Doc cleanup failed");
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
type SlackApi = ReturnType<typeof slackApi>;

/** With an `outcome`, the card becomes that one line. Nothing of the draft stays in the DM either way. */
async function cleanup(review: Review, api?: SlackApi, approved = false, outcome?: string) {
  if (!approved) await removeDocs(review.orgId, review.userId, review.docs ?? []);
  await removeFiles(review.orgId, review.files);
  if (!api) return;
  const { assertSlackOk, callSlackApi, deleteSlackMessage, updateSlackMessage } = await import("@chat-adapter/slack/api");
  for (const file of review.previews) {
    await callSlackApi("files.delete", { file }, api).then(result => assertSlackOk("files.delete", result))
      .catch(() => console.warn("Slack review file cleanup failed"));
  }
  const card = review.card ?? review.messages.at(-1);
  for (const ts of review.messages) {
    const message = { ...api, channel: review.dmChannelId, ts };
    if (outcome && ts === card && await updateSlackMessage({
      ...message, text: outcome, blocks: [{ type: "section", text: { type: "mrkdwn", text: outcome } }],
    }).then(() => true, () => false)) continue;
    await deleteSlackMessage(message).catch(() => console.warn("Slack review message cleanup failed"));
  }
}

/** The preview has no session request whose end a hook could see, so each way it can end says so here. */
const previewEnded = (id: string, outcome: ApprovalOutcome) => settleWaitingApproval(SLACK_REVIEW_SESSION, id, outcome)
  .catch(() => console.warn("A waiting approval could not be settled"));

async function discardReview(review: Review, expired = false) {
  const connection = await slackConnectionForTeam(review.teamId).catch(() => null);
  if (!connection || connection.id !== review.connectionId) return cleanup(review);
  const thread = expired && review.threadTs ? await slackPermalink(connection.botToken, review.channelId, review.threadTs) : null;
  await cleanup(review, slackApi(connection.botToken), false, expired ? copy[review.locale].expired(thread) : undefined);
}

type StateRow = { key_prefix: string; cache_key: string; value: string };

/** Delete what a removed row still holds: staged files, unpublished Docs or a whole draft with its preview messages. */
async function discardRow(row: StateRow, expired: boolean) {
  const prefix = REVIEW_PREFIXES.find(value => row.key_prefix.startsWith(value));
  if (!prefix || prefix === TURN_PREFIX) return;
  const orgId = row.key_prefix.slice(prefix.length);
  if (prefix === FILE_PREFIX) return removeFiles(orgId, JSON.parse(row.value));
  if (prefix === DOC_PREFIX) {
    const docs: (DocRef & { userId: string })[] = JSON.parse(row.value);
    return removeDocs(orgId, docs[0].userId, docs);
  }
  const review: Review = JSON.parse(row.value);
  if (expired) {
    captureProductEvent("waka_approval_resolved", reviewActor(review, row.cache_key), { channel: "slack", decision: "expired" });
    await previewEnded(row.cache_key, "expired");
  }
  await discardReview(review, expired);
}

async function clearReviews(orgId: string, filter: SQL, expired = false) {
  const rows = await db.execute<StateRow>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix IN (${filePrefix(orgId)}, ${docPrefix(orgId)}, ${reviewPrefix(orgId)}, ${turnPrefix(orgId)})
      AND ${filter} RETURNING key_prefix, cache_key, value
  `, "objects");
  for (const row of rows) await discardRow(row, expired);
  return rows.map(row => row.cache_key);
}

/** Remove expired drafts of every team, including teams that never open another review. Returns how many rows it removed. */
export async function expireAllSlackReviews(limit = 100): Promise<number> {
  const rows = await db.execute<StateRow>(sql`
    DELETE FROM chat_state_cache WHERE ctid = ANY(ARRAY(
      SELECT ctid FROM chat_state_cache
      WHERE (${sql.join(REVIEW_PREFIXES.map(prefix => sql`key_prefix LIKE ${prefix + "%"}`), sql` OR `)}) AND expires_at <= now()
      LIMIT ${limit} FOR UPDATE SKIP LOCKED
    )) RETURNING key_prefix, cache_key, value
  `, "objects");
  for (const row of rows) {
    // The rows are gone, so one that cannot be cleaned up must not leave the others' files behind.
    await discardRow(row, true).catch(() => console.warn("Slack review expiry cleanup failed"));
  }
  return rows.length;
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

// Reclaim abandoned previews on the next review or action in this workspace. expireAllSlackReviews covers quiet teams.
function expireReviews(orgId: string) {
  return clearReviews(orgId, sql`expires_at <= now()`, true);
}

async function saveReview(id: string, review: Review, expiresAt = expires()) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${reviewPrefix(review.orgId)}, ${id}, ${JSON.stringify(review)}, ${expiresAt})
  `);
}

// Use the same Markdown for the preview and delivery, even when the model omitted a link or all text.
function replyParts(review: Review, publicOrigin?: string | null, mentions?: SlackMentionLookup) {
  // Keep the stored draft and its team links intact in case posting fails and the requester retries.
  let text = review.text;
  const docs = publicOrigin ? review.docs.map(doc => {
    const url = publicOrigin + docReaderPath(doc.id);
    text = text.replaceAll(doc.url, () => url);
    return { ...doc, url };
  }) : review.docs;
  const links = docs.filter(doc => !text.includes(doc.url))
    .map(doc => `[${doc.title.replace(/[\\[\]<>]/g, "\\$&")}](${doc.url})`);
  return slackMarkdownChunks([text, ...links].filter(Boolean).join("\n\n"), mentions ? { mentions } : undefined);
}

function replyBody(markdownText: string) {
  const table = buildSlackReplyPayload(markdownText);
  return table ? { blocks: table.blocks, text: table.markdown } : { markdownText };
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
async function reviewDestination(review: Review, api: SlackApi) {
  const channel = review.channelId;
  if (channel.startsWith("D")) return {};
  const { callSlackApi } = await import("@chat-adapter/slack/api");
  const signal = AbortSignal.timeout(2_000);
  const options: SlackApiOptions = { ...api, fetch: (input, init) => fetchSlack(input, { ...init, signal }) };
  const [info, link] = await Promise.all([
    callSlackApi("conversations.info", { channel }, options).catch(() => null),
    review.threadTs ? slackPermalink(api.token, channel, review.threadTs) : null,
  ]);
  const name = info?.ok && record(info.channel)?.name;
  return { name: typeof name === "string" ? name.trim() : undefined, permalink: link ?? undefined };
}

const SLACK_CHANNEL_ID = /^[CG][A-Z0-9]+$/;

type ReviewedChannel = Pick<Review, "orgId" | "userId" | "memberId" | "teamId" | "channelId">;

async function isTeamAdmin(review: ReviewedChannel) {
  const member = await db.query.member.findFirst({
    where: { id: review.memberId, organizationId: review.orgId, userId: review.userId }, columns: { role: true },
  });
  return isOrgAdminRole(member?.role);
}

// The channel setting only skips review in Slack Connect rooms; guest and unverified rooms are always reviewed.
// Admins can switch the channel to direct posting from the card; others learn whom to ask. Never blocks the review.
export async function directPostingOffer(review: ReviewedChannel, botToken: string): Promise<{ admin?: true; admins?: string } | undefined> {
  try {
    if (!SLACK_CHANNEL_ID.test(review.channelId)) return;
    const policy = await resolveSlackChannelPolicy(review.orgId, review.teamId, review.channelId);
    if (!policy.enabled || !policy.workspaceAllowExternal) return;
    if ((await readSlackRoom(botToken, review.channelId)).audience !== "external") return;
    if (await isTeamAdmin(review)) return { admin: true };
    const admins = await adminNames(review.orgId);
    return admins ? { admins } : undefined;
  } catch {
    console.warn("Slack direct posting offer unavailable");
  }
}

async function enableDirectPosting(review: Review, api: SlackApi) {
  const labels = copy[review.locale];
  const settings = consoleUrl("/channels", review.orgId);
  let text = labels.autoFailed(settings);
  try {
    const policy = await resolveSlackChannelPolicy(review.orgId, review.teamId, review.channelId);
    if (!await isTeamAdmin(review)) text = labels.autoNotAdmin;
    else if (policy.enabled && SLACK_CHANNEL_ID.test(review.channelId)) {
      const saved = await saveSlackChannelPolicies(review.orgId, review.userId, {
        slackTeamId: review.teamId, connectionId: review.connectionId,
        updates: [{ channelId: review.channelId, threadReplyMode: "auto", newPostsMode: "auto" }],
      }, "slack");
      if (saved) text = labels.autoOn(review.channelId, settings);
    }
  } catch {
    console.warn("Slack direct posting update failed");
  }
  const { postSlackMessage } = await import("@chat-adapter/slack/api");
  await postSlackMessage({ ...api, channel: review.dmChannelId, text })
    .catch(() => console.warn("Slack direct posting notice failed"));
}

/** Returns a link to the card, or null when the reply went straight to the requester's own DM and needs no review. */
async function preview(id: string, review: Review, api: SlackApi): Promise<{ url: string | null } | null> {
  const { deleteSlackMessage, postSlackMessage, updateSlackMessage } = await import("@chat-adapter/slack/api");
  const labels = copy[review.locale];
  const permissions = await isSlackExternalPermissionsEnabled({ team: { id: review.orgId } });
  const separatePost = !review.threadTs || review.post === true;
  const upgraded = separatePost || permissions ||
    await isSlackExternalUxEnabled({ team: { id: review.orgId }, user: { id: review.userId } });
  const { name, permalink } = upgraded ? await reviewDestination(review, api) : {};
  const offer = upgraded && !review.channelId.startsWith("D") ? await directPostingOffer(review, api.token) : undefined;
  const warning = (review.attachmentsLost ? labels.attachmentsLost + "\n" : "") + (upgraded
    ? (review.docs.length ? labels.docWarning + " " : "") +
      (review.threadTs ? labels.warning(review.channelId, permalink) : labels.newPost(review.channelId))
    : (review.docs.length ? labels.legacyDocWarning : labels.legacyWarning)(review.channelId));
  // The why and who-to-ask go in small grey text under the destination so the card stays short.
  const note = [upgraded && labels.note, offer?.admins && labels.adminHint(offer.admins), labels.valid].filter(Boolean)
    .join(review.locale === "zh" ? "" : " ");
  const label = upgraded && (name || review.threadTs) ? labels.post(name) : labels.legacyPost;
  const postLabel = label.length <= 75 ? label : label.slice(0, 74).replace(/[\uD800-\uDBFF]$/, "") + "…";
  const notice = { type: "section", text: { type: "mrkdwn", text: warning } };
  const hint = { type: "context", elements: [{ type: "mrkdwn", text: note }] };
  let url: string | null = null;
  const controls = { type: "actions", elements: [
    { type: "button", action_id: SLACK_EXT_REVIEW_POST_ACTION_ID, style: "primary", text: { type: "plain_text", text: postLabel }, value: id },
    ...(offer?.admin ? [{
      type: "button", action_id: SLACK_EXT_REVIEW_POST_AUTO_ACTION_ID, text: { type: "plain_text", text: labels.postAuto }, value: id,
      confirm: {
        title: { type: "plain_text", text: labels.autoConfirmTitle },
        text: { type: "plain_text", text: labels.autoConfirm(name) },
        confirm: { type: "plain_text", text: labels.autoConfirmYes },
        deny: { type: "plain_text", text: labels.autoConfirmNo },
      },
    }] : []),
    { type: "button", action_id: SLACK_EXT_REVIEW_REJECT_ACTION_ID, style: "danger", text: { type: "plain_text", text: labels.reject }, value: id },
  ] };
  async function post(blocks: object[]) {
    const interactive = blocks.includes(controls);
    const message = await postSlackMessage({
      ...api, channel: review.slackUserId, blocks: blocks.filter(block => block !== controls), text: warning,
    });
    if (!message.channel?.startsWith("D") || !message.id || (review.dmChannelId && review.dmChannelId !== message.channel)) {
      throw new Error("Slack did not return the review DM");
    }
    review.dmChannelId = message.channel;
    review.messages.push(message.id);
    if (!interactive) return;
    review.card = message.id;
    // Slack can deliver a button click before acknowledging the write that made it visible.
    await saveReview(id, review);
    try {
      await updateSlackMessage({ ...api, channel: message.channel, ts: message.id, blocks, text: warning });
      const place = await slackCardPlace(review.teamId, review.channelId, { channelId: message.channel, ts: message.id });
      url = place.url;
      await saveWaitingApproval({
        orgId: review.orgId, userId: review.userId, sessionId: SLACK_REVIEW_SESSION, interactionId: id, channel: "slack",
        title: labels.post(place.room ?? undefined), at: new Date().toISOString(), ...place,
      }, new Date(expires())).catch(() => console.warn("A waiting approval could not be saved"));
      if (permissions || (upgraded && !separatePost)) captureProductEvent("waka_feature_exposed", { orgId: review.orgId, userId: review.userId, source: "slack", key: id }, {
        experiment_code: permissions ? "slack_external_permissions" : "slack_external_ux", variant: "enabled", surface: "slack_review",
      });
    } catch (error) {
      const [unclaimed] = await db.execute(sql`
        DELETE FROM chat_state_cache WHERE key_prefix = ${reviewPrefix(review.orgId)} AND cache_key = ${id}
          AND value = ${JSON.stringify(review)} RETURNING cache_key
      `, "objects");
      if (unclaimed) throw error;
    }
  }

  const parts = replyParts(review);

  // When conversation metadata scopes are missing, a 1:1 DM with Waka resolves to audience="unknown".
  // Posting to the requester's user ID lets Slack confirm their own DM channel using only chat:write.
  if (review.channelId.startsWith("D")) {
    if (parts.length) {
      const first = await postSlackMessage({ ...api, channel: review.slackUserId, threadTs: review.threadTs, ...replyBody(parts[0]!) });
      if (!first.channel?.startsWith("D") || !first.id) throw new Error("Slack did not return the review DM");
      review.dmChannelId = first.channel;
      review.messages.push(first.id);
      if (first.channel === review.channelId) {
        for (const markdownText of parts.slice(1)) {
          const extra = await postSlackMessage({ ...api, channel: review.channelId, threadTs: review.threadTs, ...replyBody(markdownText) });
          if (extra.id) review.messages.push(extra.id);
        }
        for (const file of review.files) {
          review.previews.push(await upload(api, review.orgId, file, review.channelId, review.threadTs));
        }
        return null;
      }
      for (const file of review.files) {
        review.previews.push(await upload(api, review.orgId, file, review.dmChannelId));
      }
      for (const [index, text] of parts.slice(1).entries()) {
        await post([
          ...(buildSlackReplyPayload(text)?.blocks ?? [{ type: "markdown", text }]),
          ...(index === parts.length - 2 ? [notice, hint, controls] : []),
        ]);
      }
      if (parts.length === 1) await post([notice, hint, controls]);
      return { url };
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
        return null;
      }
      for (const file of review.files) {
        review.previews.push(await upload(api, review.orgId, file, review.dmChannelId));
      }
      await post([notice, hint, controls]);
      return { url };
    }
    return null;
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
      ...(text ? buildSlackReplyPayload(text)?.blocks ?? [{ type: "markdown", text }] : []),
      ...(index === parts.length - 1 ? [notice, hint, controls] : []),
    ]);
  }
  return { url };
}

export async function privateSlackNotice(ctx: Context, text: string | null) {
  const user = (ctx.session.auth.current ?? ctx.session.auth.initiator)?.attributes.slackUserId;
  if (text && typeof user === "string") {
    const { channelId, threadTs, installationTeamId, triggeringMessageTs } = ctx.channel.state;
    const botToken = channelId && await resolveSlackBotToken({ teamId: installationTeamId ?? undefined }).catch(() => null);
    if (botToken) await postSlackNotice(botToken, { channelId, threadTs, askedTs: triggeringMessageTs }, user, text);
  }
}

async function queueReview(review: Review, api: SlackApi, ctx?: Context) {
  const id = randomUUID();
  const card = await preview(id, review, api);
  if (!card) {
    await removeFiles(review.orgId, review.files);
    return;
  }
  captureProductEvent("waka_approval_requested", reviewActor(review, id), { channel: "slack", approval_kind: "external_post" });
  captureProductEvent("waka_approval_presented", reviewActor(review, id), { channel: "slack", delivery_evidence: "provider_accepted" });
  const expiry = expireReviews(review.orgId).catch(() => console.warn("Slack review expiry failed"));
  if (ctx) ctx.waitUntil(expiry);
  else await expiry;
  return { id, url: card.url };
}

// A separate post must never consume files or Docs staged for the reply in the originating thread.
// A task's saved result goes back to its own thread as the reply it was: `post` is false.
export async function reviewSlackPost(
  target: SlackReviewRecipient & Pick<Review, "eventRunId" | "orgId" | "connectionId" | "teamId" | "channelId" | "post" | "attachmentsLost">,
  botToken: string, text: string, threadTs = "", askedIn?: { channelId: string; threadTs?: string; askedTs?: string }) {
  const api = slackApi(botToken);
  const review: Review = { post: true, ...target, text, locale: await memberLocale(target.userId), threadTs,
    files: [], docs: [], dmChannelId: "", messages: [], previews: [] };
  try {
    const queued = await queueReview(review, api);
    if (queued && askedIn && !askedIn.channelId.startsWith("D")) {
      await postSlackNotice(botToken, askedIn, review.slackUserId, copy[review.locale].sent(queued.url, review.channelId));
    }
    return queued;
  } catch {
    await cleanup(review, api);
    throw new Error("slack_preview_failed");
  }
}

/** `actions` are blocks shown below the text, such as buttons. */
export async function postSlackChannelMessage(token: string, channel: string, text: string, signal: AbortSignal, threadTs?: string, actions?: Record<string, unknown>[]) {
  const { postSlackMessage } = await import("@chat-adapter/slack/api");
  let ts: string | undefined;
  const parts = slackMarkdownChunks(text);
  for (const [index, part] of parts.entries()) {
    signal.throwIfAborted();
    const table = buildSlackReplyPayload(part);
    // Slack takes blocks or markdown_text, not both. With blocks, `text` is what a notification shows.
    const body = actions && index === parts.length - 1
      ? { blocks: [...(table?.blocks ?? [{ type: "markdown", text: part }]), ...actions], text: part }
      : replyBody(part);
    const message = await postSlackMessage({ ...slackApi(token), channel, ...(threadTs ? { threadTs } : {}), ...body });
    if (!message.id) throw new Error("slack_send_failed");
    ts ??= message.id;
  }
  return ts;
}

/** Post without sending again. `RefusedDelivery` means that nothing was posted. After any other failure it may have arrived. */
export function postSlackOnce(token: string, channel: string, text: string, threadTs?: string) {
  const signal = AbortSignal.timeout(15_000);
  // The signal stops later parts of a message, not a request that Slack leaves hanging.
  const late = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  return deliverFinalReply("slack", () => Promise.race([postSlackChannelMessage(token, channel, text, signal, threadTs), late]),
    undefined, undefined, "scheduled");
}

export async function reviewSlackReply(ctx: Context, turnId: string, text = "", recipient?: SlackReviewRecipient) {
  const scope = memberScope(ctx.session.auth);
  const attrs = ctx.session.auth.current?.attributes;
  if (!scope || !attrs) return;
  const { orgId } = scope;
  const { userId, memberId } = recipient ?? scope;
  let staged: Pick<Review, "files" | "docs"> = { files: [], docs: [] };
  let review: Review | undefined;
  let api: SlackApi | undefined;
  let locale: Locale = "en";
  try {
    staged = await takeStaged(orgId, ctx.session.id, turnId);
    text = localSlackSources(text, ctx.channel.slack.channelId);
    if (!text && !staged.files.length && !staged.docs.length) return;
    const { slackTeamId: teamId } = attrs;
    const slackUserId = recipient?.slackUserId ?? attrs.slackUserId;
    const target = slackDeliveryTarget(attrs, ctx.channel.slack);
    if (recipient && (!attrs.scheduledOccurrenceId || attrs.scheduledRecipientMemberId !== recipient.memberId)) {
      throw new Error("Slack review recipient unavailable");
    }
    if (!userId || !memberId || typeof teamId !== "string" || typeof slackUserId !== "string" ||
        !/^[UW][A-Z0-9]+$/.test(slackUserId) || !target || (!target.threadTs && !recipient) ||
        teamId !== ctx.channel.state.installationTeamId) {
      throw new Error("Slack review recipient unavailable");
    }
    const { channelId, threadTs = "" } = target;
    locale = await memberLocale(userId);
    const connection = await slackConnectionForTeam(teamId, true);
    if (connection?.organizationId !== orgId) throw new Error("Slack workspace disconnected");
    api = slackApi(connection.botToken);
    review = { connectionId: connection.id, orgId, memberId, userId, teamId, slackUserId, channelId, threadTs,
      ...(typeof attrs.eventRunId === "string" && { eventRunId: attrs.eventRunId }),
      text, ...staged, locale, dmChannelId: "", messages: [], previews: [] };
    const queued = await queueReview(review, api, ctx);
    // A scheduled run has nobody waiting in the thread.
    if (queued && !recipient) await privateSlackNotice(ctx, copy[locale].sent(queued.url));
    return queued?.id;
  } catch {
    // Never let Eve's undelivered-reply fallback post into the original room.
    if (review) await cleanup(review, api);
    else {
      await removeFiles(orgId, staged.files);
      if (userId) await removeDocs(orgId, userId, staged.docs);
    }
    if (recipient) throw new Error("slack_preview_failed" + (text && (staged.files.length || staged.docs.length) ? ATTACHMENTS_LOST : ""));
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
  if (row) {
    const review: Review = JSON.parse(row.value);
    captureProductEvent("waka_approval_resolved", reviewActor(review, reviewId), { channel: "slack", decision: "withdrawn" });
    await previewEnded(reviewId, "withdrawn");
    await discardReview(review);
  }
}

/** Why an approved draft cannot be posted now, in words for its requester. Null when nothing is in the way. */
async function postingBlocked(review: Review, connection: SlackWebhookConnection, policy: Awaited<ReturnType<typeof resolveSlackChannelPolicy>>, separatePost: boolean) {
  const labels = copy[review.locale];
  if (review.eventRunId) {
    const run = await db.query.eventHandlerRun.findFirst({
      where: { id: review.eventRunId, organizationId: review.orgId, status: { in: ["running", "completed"] } }, columns: { handlerId: true, sourceId: true },
    });
    if (!run || !await eventSourceAllowsExternal(review.orgId, run.sourceId)) return labels.automationOff;
    const chat = await db.query.chat.findFirst({
      where: { organizationId: review.orgId, platform: "slack", channelId: review.channelId, threadRootId: connection.id }, columns: { id: true },
    });
    if (!chat || !await db.query.eventHandler.findFirst({
      where: { id: run.handlerId, status: "active", deliveryChannel: "chat", targetChatId: chat.id, createdByUserId: review.userId },
      columns: { id: true },
    })) return labels.automationOff;
  }
  const paused = policy.enabled && !policy.workspaceAllowExternal;
  if (!separatePost && !paused) return null;
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const room = await readSlackRoom(connection.botToken, review.channelId, signal);
  if (paused && room.audience === "external") return labels.paused(await slackPausedNotice(review.orgId, review.locale, review.userId));
  if (room.isMember === undefined) return labels.unverified;
  if (paused && room.audience === "unknown") return room.isMember ? labels.unverified : labels.wakaMissing(review.channelId, connection.botUserId);
  if (!separatePost) return null;
  if (room.archived) return labels.archived(review.channelId);
  if (!room.isMember || room.isGroupDm) return labels.wakaMissing(review.channelId, connection.botUserId);
  const members = await slackChannelMembers(connection.botToken, review.channelId, signal);
  if (!members) return labels.unverified;
  return members.has(review.slackUserId) ? null : labels.memberMissing(review.channelId);
}

/** Why Slack took no part of an approved draft. It stays, so the button works again once the cause is gone. */
async function postingRefused({ locale, channelId }: Review, { botToken, botUserId }: SlackWebhookConnection) {
  const labels = copy[locale];
  const room = SLACK_CHANNEL_ID.test(channelId) ? await readSlackRoom(botToken, channelId, AbortSignal.timeout(SLACK_VERIFICATION_MS)) : undefined;
  if (room?.archived) return labels.archived(channelId);
  return room?.isMember === false && !room.isGroupDm ? labels.wakaMissing(channelId, botUserId) : labels.retry;
}

export async function handleSlackReviewAction(id: string, action: string, requester: string, team: string, responseUrl?: string) {
  const connection = slackWebhookContext.getStore()?.connection;
  if (!connection || connection.slackTeamId !== team) return;
  const api = slackApi(connection.botToken);
  // Seen only by the person who pressed, and the card stays as it is.
  const say = async (text: string) => { if (responseUrl) await postSlackResponseNotice(responseUrl, text, fetchSlack); };
  const prefix = reviewPrefix(connection.organizationId);
  const [pending] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${prefix} AND cache_key = ${id} AND expires_at > now()
  `, "objects");
  if (!pending) {
    // An expired card now says so itself.
    const expired = await expireReviews(connection.organizationId);
    return expired.includes(id) ? undefined : say(copy[await slackTeamLocale(connection.organizationId)].handled);
  }
  const review: Review = JSON.parse(pending.value);
  review.docs ??= []; // Cards issued before Doc review still have up to 24 hours to run.
  const separatePost = !review.threadTs || review.post === true;
  if (review.connectionId !== connection.id || review.teamId !== team || review.slackUserId !== requester ||
      typeof review.threadTs !== "string" || (separatePost && !SLACK_CHANNEL_ID.test(review.channelId))) return;
  const labels = copy[review.locale];
  const posting = action === SLACK_EXT_REVIEW_POST_ACTION_ID || action === SLACK_EXT_REVIEW_POST_AUTO_ACTION_ID;
  const policy = await resolveSlackChannelPolicy(review.orgId, team, review.channelId);
  let member: Awaited<ReturnType<typeof resolveSlackMember>>;
  try {
    member = await resolveSlackMember(requester, team, false, policy.enabled || separatePost ? true : "fresh");
  } catch {
    return say(labels.unverified);
  }
  if (member?.memberId !== review.memberId || member.orgId !== review.orgId || member.userId !== review.userId) return;
  const blocked = posting && await postingBlocked(review, connection, policy, separatePost);
  if (blocked) return say(blocked);

  const [claimed] = await db.execute<{ value: string; expires: string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${prefix} AND cache_key = ${id} AND expires_at > now() AND value = ${pending.value}
    RETURNING value, expires_at::text AS expires
  `, "objects");
  if (!claimed) return say(labels.handled);
  let posted = false;
  let firstTs: string | undefined;
  let sentParts = 0;
  if (posting) {
    const { postSlackMessage } = await import("@chat-adapter/slack/api");
    const actor = { organizationId: review.orgId, userId: review.userId };
    let published = false;

    try {
      if (review.docs.length) {
        await applyDocReview(actor, review.docs, "publish");
        published = true;
      }
      // Resolve internal teammates in this Slack Connect channel only when publishing, never in the DM preview.
      const mentions = review.text.includes("@") && SLACK_CHANNEL_ID.test(review.channelId) &&
        policy.enabled && policy.workspaceAllowExternal &&
        (await readSlackRoom(connection.botToken, review.channelId, AbortSignal.timeout(2_000)).catch(() => undefined))?.audience === "external"
        ? await slackChannelMentionLookup(review.orgId, review.teamId, review.channelId) : undefined;
      for (const markdownText of replyParts(review, docsPublicOrigin(), mentions)) {
        const message = await postSlackMessage({ ...api, channel: review.channelId, threadTs: review.threadTs || undefined, ...replyBody(markdownText) });
        firstTs ??= message.id;
        sentParts++;
      }
      for (const file of review.files) {
        await upload(api, review.orgId, file, review.channelId, review.threadTs || undefined);
        sentParts++;
      }
      posted = true;
    } catch (error) {
      let stale = error instanceof DocError && (error.code === "version_conflict" || error.code === "not_found");
      if (!sentParts && published) {
        const reverted = await applyDocReview(actor, review.docs, "rollback").catch(() => {
          console.warn("Slack review Doc rollback failed");
          return [];
        });
        stale = reverted.length !== review.docs.length;
      }
      if (stale) {
        captureProductEvent("waka_approval_resolved", reviewActor(review, id), { channel: "slack", decision: "accepted" });
        await previewEnded(id, "approved");
        captureProductEvent("waka_reply_delivery_finished", reviewActor(review, id), { channel: "slack", outcome: "failed", part_count: sentParts });
        await cleanup(review, api, true);
        await postSlackMessage({ ...api, channel: review.dmChannelId, text: labels.stale });
        return;
      }
      if (!sentParts) {
        await saveReview(id, review, claimed.expires);
        return say(await postingRefused(review, connection));
      }
      await postSlackMessage({ ...api, channel: review.dmChannelId, text: labels.partial }).catch(() => undefined);
    }
  }
  captureProductEvent("waka_approval_resolved", reviewActor(review, id), { channel: "slack", decision: posting ? "accepted" : "declined" });
  await previewEnded(id, posting ? "approved" : "denied");
  if (posting) captureProductEvent("waka_reply_delivery_finished", reviewActor(review, id), {
    channel: "slack", outcome: posted ? "sent" : "partial", part_count: sentParts,
  });
  const link = firstTs ?? review.threadTs;
  await cleanup(review, api, posting, !posting ? labels.discarded
    : posted ? labels.posted(review.channelId, link && await slackPermalink(connection.botToken, review.channelId, link)) : undefined);
  if (posted && action === SLACK_EXT_REVIEW_POST_AUTO_ACTION_ID) await enableDirectPosting(review, api);
}
