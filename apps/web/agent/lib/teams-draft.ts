import { createHash } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq, gt, like, sql } from "drizzle-orm";
import type { TeamsChannelContext, TeamsHandle, TeamsInvokeActivity, TeamsMessageActivity } from "eve/channels/teams";
import { z } from "zod";

import { readTeamsSettings } from "../../lib/teams-config";
import { memberLocale } from "./connector-sign-in";
import { installedTeamsHandle, teamsRetryCheck, validService } from "./teams-directory";
import { teamsChannelHost } from "./teams-history";
import { externalRoom } from "./teams-external";
import { currentTeamsSender } from "./teams-member";
import { connectorFetch } from "./teams-messaging";
import { teamsDestination } from "./teams-scheduled";
import type { MemberAuth } from "./tool-support";

const labels = {
  en: ["Review before posting to this external conversation:", "Post reply", "Discard", "Open your private chat with Waka and send a message to review your draft.", "Open private chat", "Reply posted.", "Draft discarded.", "Delivery could not be confirmed. Check the original thread before sending again."],
  zh: ["发布到以下外部会话前，请先审核回复", "发布回复", "放弃草稿", "请打开与 Waka 的私聊，发一条消息以审核草稿。", "打开私聊", "回复已发布。", "草稿已放弃。", "无法确认投递结果。再次发送前请查看原消息串。"],
  de: ["Antwort vor dem Senden an diese externe Unterhaltung prüfen:", "Antwort senden", "Verwerfen", "Öffnen Sie den privaten Chat mit Waka und senden Sie eine Nachricht, um Ihren Entwurf zu prüfen.", "Privaten Chat öffnen", "Antwort gesendet.", "Entwurf verworfen.", "Die Zustellung konnte nicht bestätigt werden. Prüfen Sie den ursprünglichen Thread vor dem erneuten Senden."],
  "pt-BR": ["Revise antes de publicar nesta conversa externa:", "Publicar resposta", "Descartar", "Abra a conversa privada com a Waka e envie uma mensagem para revisar seu rascunho.", "Abrir conversa privada", "Resposta publicada.", "Rascunho descartado.", "Não foi possível confirmar a entrega. Confira a conversa original antes de reenviar."],
} as const;
const id = z.string().min(1);
const attrsSchema = z.looseObject({
  orgId: id, memberId: id, userId: id, teamsConnectionId: id, teamsAddress: id,
  teamsTenantId: id, teamsUserId: id, teamsAadObjectId: id, teamsConversationId: id,
  teamsConversationType: z.enum(["channel", "groupChat"]), teamsReplyToId: id, teamsExternalFingerprint: id,
});
const draftSchema = z.object({
  attrs: attrsSchema, room: id, bot: id, service: id, text: id,
  locale: z.enum(["en", "zh", "de", "pt-BR"]), token: id,
  dm: id.optional(), card: id.optional(), lease: z.number(),
});
type Draft = z.infer<typeof draftSchema>;
type Input = TeamsMessageActivity | TeamsInvokeActivity;
const cache = tables.chatStateCache;
const digest = (...fields: string[]) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const namespace = (org: string) => "openwaka:teams-draft:" + org;
const sender = (tenant: string, user: string) => digest(tenant, user) + ":";
const encode = (item: Draft) => sealChannelSecret(JSON.stringify(item));

function decode(value: string) {
  try { return draftSchema.safeParse(JSON.parse(openChannelSecret(value))).data; } catch { return; }
}

function record(item: Draft) {
  return { keyPrefix: namespace(item.attrs.orgId), cacheKey: sender(item.attrs.teamsTenantId, item.attrs.teamsUserId) + item.token };
}

async function replace(item: Draft, before: string, after: string) {
  const { keyPrefix, cacheKey } = record(item);
  const [changed] = await db.update(cache).set({ value: after }).where(and(
    eq(cache.keyPrefix, keyPrefix), eq(cache.cacheKey, cacheKey), eq(cache.value, before), gt(cache.expiresAt, new Date()),
  )).returning({ key: cache.cacheKey });
  return !!changed;
}

async function live(item: Draft) {
  const room = await externalRoom({ ...item.attrs, teamsServiceUrl: item.service }).catch(() => undefined);
  return room?.fingerprint === item.attrs.teamsExternalFingerprint && room.room === item.room &&
    room.botId === item.bot && room.serviceUrl === item.service && room.scope === item.attrs.teamsConversationType &&
    room.tenant === item.attrs.teamsTenantId;
}

async function privateOwner(item: Draft, activity: Input, target: TeamsHandle) {
  const a = item.attrs;
  return activity.scope === "personal" && activity.conversation.conversationType === "personal" &&
    !activity.conversation.isGroup && activity.raw.channelId === "msteams" && activity.conversation.id !== item.room &&
    !activity.conversation.id.includes(";messageid=") && activity.from.role?.toLowerCase() !== "bot" &&
    activity.from.id !== item.bot && activity.recipient.id === item.bot && activity.from.id === a.teamsUserId &&
    activity.from.aadObjectId === a.teamsAadObjectId && activity.tenantId === a.teamsTenantId &&
    (!activity.conversation.tenantId || activity.conversation.tenantId === a.teamsTenantId) &&
    validService(activity.serviceUrl) && target.serviceUrl === activity.serviceUrl &&
    target.tenantId === a.teamsTenantId && target.conversationType === "personal" && target.conversationId === activity.conversation.id &&
    await currentTeamsSender(activity, target, a);
}

const openThread = { en: "View conversation", zh: "查看原会话", de: "Unterhaltung öffnen", "pt-BR": "Ver conversa" };

async function conversationLink({ attrs, room }: Draft) {
  const message = attrs.teamsReplyToId;
  const url = new URL("https://teams.microsoft.com/l/message/" + encodeURIComponent(room) + "/" + encodeURIComponent(message));
  if (attrs.teamsConversationType === "channel") {
    const group = await teamsChannelHost({ orgId: attrs.orgId, connectionId: attrs.teamsConnectionId, room });
    if (!group) return;
    url.searchParams.set("tenantId", attrs.teamsTenantId);
    url.searchParams.set("groupId", group);
    url.searchParams.set("parentMessageId", message);
  } else {
    url.searchParams.set("context", JSON.stringify({ contextType: "chat" }));
  }
  return url.href;
}

const receipt = z.object({ id });

async function preview(item: Draft, target: TeamsHandle, lease: string, until: number, activity?: Input) {
  const allowed = async () => await live(item) && (!activity || await privateOwner(item, activity, target)) && Date.now() < until;
  if (!await allowed()) return false;
  let dm = activity?.conversation.id;
  if (!dm) {
    const opened = await target.request("/v3/conversations", {
      tenantId: item.attrs.teamsTenantId, bot: { id: item.bot }, isGroup: false,
      members: [{ id: item.attrs.teamsUserId }], channelData: { tenant: { id: item.attrs.teamsTenantId } },
    });
    if (!opened.ok) return false;
    dm = receipt.safeParse(opened.body).data?.id;
  }
  if (!dm || dm === item.room || dm.includes(";messageid=")) return false;

  const copy = labels[item.locale];
  const literal = (text: string) => ({ type: "RichTextBlock", inlines: [{ type: "TextRun", text }] });
  const url = await conversationLink(item);
  if (!url) return false;
  const parts = item.text.match(/[\s\S]{1,3000}/gu)!;
  for (const [i, part] of parts.entries()) {
    if (!await allowed()) return false;
    const final = i + 1 === parts.length;
    const actions = final ? (["post", "reject"] as const).map((decision, index) => ({
      type: "Action.Submit", title: index === 0 ? copy[1] : copy[2], data: { wakaDraft: item.token, decision },
    })) : [];
    const content = { type: "AdaptiveCard", version: "1.5",
      actions: [...actions, { type: "Action.OpenUrl", title: openThread[item.locale], url }], body: [
      literal(copy[0] + (parts.length > 1 ? " (" + (i + 1) + "/" + parts.length + ")" : "")), literal(part),
    ] };
    const path = "/v3/conversations/" + encodeURIComponent(dm) + "/activities";
    const result = await teamsRetryCheck.run(allowed, () => target.request(path, { type: "message",
      attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content }],
    }));
    const card = result.ok && receipt.safeParse(result.body).data?.id;
    if (!card) return false;
    if (final) return replace(item, lease, encode({ ...item, dm, card, lease: 0 }));
  }
  return false;
}

export async function reviewTeamsDraft(auth: NonNullable<MemberAuth["current"]>, channel: TeamsChannelContext, text: string, key: string) {
  const attrs = attrsSchema.safeParse(auth.attributes).data;
  if (!attrs || auth.authenticator !== "waka-teams" || auth.principalType !== "user" || auth.principalId !== attrs.userId ||
      attrs.scheduledOccurrenceId || attrs.scheduledSegmentId || !key || !text.trim()) return;
  const dest = teamsDestination(attrs);
  const { teams } = channel;
  if (!dest || teams.conversationId !== dest.fields.teamsConversationId ||
      teams.tenantId !== attrs.teamsTenantId || teams.conversationType !== attrs.teamsConversationType ||
      teams.replyToActivityId !== attrs.teamsReplyToId || !channel.state.bot?.id) return;
  const item: Draft = {
    attrs, bot: channel.state.bot.id, room: dest.room, service: teams.serviceUrl, text,
    token: digest(attrs.teamsAddress, key), locale: await memberLocale(attrs.userId), lease: Date.now() + 60_000,
  };
  if (!await live(item)) return;
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix LIKE 'openwaka:teams-draft:%' AND expires_at <= now()`);
  const lease = encode(item);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60_000);
  const [inserted] = await db.insert(cache).values({ ...record(item), value: lease, expiresAt })
    .onConflictDoNothing().returning({ key: cache.cacheKey });
  if (!inserted || await preview(item, teams, lease, Math.min(item.lease, +expiresAt)).catch(() => false)) return;
  if (!await replace(item, lease, encode({ ...item, lease: 0 })) || !await live(item)) return;
  const copy = labels[item.locale];
  const appId = readTeamsSettings()?.appId;
  const hint = appId ? copy[3] + " [" + copy[4] + "](https://teams.microsoft.com/l/chat/0/0?users=" +
    encodeURIComponent("28:" + appId) + ")" : copy[3];
  await teamsRetryCheck.run(() => live(item), () => channel.thread.post({ text: hint, textFormat: "markdown" }));
}

async function lookup(activity: Input) {
  if (activity.scope !== "personal" || !activity.tenantId || !activity.from.id || !validService(activity.serviceUrl)) return;
  const link = await db.query.teamsConnection.findFirst({ where: { teamsTenantId: activity.tenantId,
    botId: activity.recipient.id }, columns: { organizationId: true } });
  if (link) return and(eq(cache.keyPrefix, namespace(link.organizationId)), gt(cache.expiresAt, new Date()));
}

export async function retryTeamsDraft(activity: TeamsMessageActivity, target: TeamsHandle): Promise<boolean> {
  const where = await lookup(activity);
  if (!where) return false;
  const prefix = sender(activity.tenantId!, activity.from.id);
  const rows = await db.select().from(cache).where(and(where, like(cache.cacheKey, prefix + "%")));
  let delivered = false;
  for (const row of rows) {
    const item = decode(row.value);
    if (!item || item.card || item.lease > Date.now() || !await privateOwner(item, activity, target) || !await live(item)) continue;
    item.lease = Date.now() + 60_000;
    const lease = encode(item);
    if (!await replace(item, row.value, lease)) continue;
    if (await preview(item, target, lease, Math.min(item.lease, +row.expiresAt!), activity).catch(() => false)) delivered = true;
    else await replace(item, lease, encode({ ...item, lease: 0 }));
  }
  return delivered;
}

const submission = z.object({ wakaDraft: z.string().regex(/^[a-f0-9]{64}$/), decision: z.enum(["post", "reject"]) });

export async function submitTeamsDraft(activity: Input, target: TeamsHandle): Promise<boolean> {
  const wrapped = z.object({ action: z.object({ data: submission }) }).safeParse(activity.value).data;
  const data = wrapped?.action.data ?? submission.safeParse(activity.value).data;
  if (!data) return false;
  const where = await lookup(activity);
  if (!where || !activity.id.trim() || !activity.replyToId) return true;
  const key = sender(activity.tenantId!, activity.from.id) + data.wakaDraft;
  const [row] = await db.select().from(cache).where(and(where, eq(cache.cacheKey, key)));
  const item = row && decode(row.value);
  if (!item || item.token !== data.wakaDraft || item.dm !== activity.conversation.id || item.card !== activity.replyToId ||
      !await privateOwner(item, activity, target)) return true;
  // Keep a receipt until expiry so replaying the original output event cannot recreate a consumed draft.
  if (!await replace(item, row.value, sealChannelSecret("closed"))) return true;
  const copy = labels[item.locale];
  let status: string = copy[6];
  if (data.decision === "post") {
    status = copy[7];
    const settings = readTeamsSettings();
    const allowed = async () => await live(item) && await privateOwner(item, activity, target) && Date.now() < +row.expiresAt!;
    if (settings && await allowed()) {
      const handle = installedTeamsHandle(settings, { serviceUrl: item.service, tenantId: item.attrs.teamsTenantId,
        bot: { id: item.bot }, conversationType: item.attrs.teamsConversationType, conversationId: item.attrs.teamsConversationId,
        replyToActivityId: item.attrs.teamsReplyToId }, AbortSignal.timeout(120_000), connectorFetch);
      try {
        for (const part of item.text.match(/[\s\S]{1,6000}/gu)!) {
          if (!await allowed() || !(await teamsRetryCheck.run(allowed, () => handle.replyToActivity({ text: part, textFormat: "plain" }))).id) {
            throw new Error("Unconfirmed Teams reply");
          }
        }
        status = copy[5];
      } catch { /* Delivery may be partial. Never post the draft again. */ }
    }
  }
  // Replace only the clicked private card. An outdated or ambiguous send stays consumed.
  const path = "/v3/conversations/" + encodeURIComponent(activity.conversation.id) + "/activities/" + encodeURIComponent(activity.replyToId);
  await target.request(path, { type: "message", text: status, attachments: [] }, { method: "PUT" }).catch(() => undefined);
  return true;
}
