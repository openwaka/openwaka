import { db, writeTaskSessionState, openChannelSecret, sealChannelSecret, tables, type Database } from "@waka/db";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import type { HookContext } from "eve/hooks";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isLocale, type Locale } from "../../lib/locale";
import { automatedTurn } from "./chat-audience";
import { repliedInFull, VIDEO_STOP } from "./credit-notice";
import { RefusedDelivery, SlackRateLimited } from "./final-reply";
import { reminderChatOf } from "./identity";
import { readersOf } from "./stopped-requests";
import { memberScope, record } from "./tool-support";
import { chargeAnchorId } from "./turn-credits";
import { postVideoNotice } from "./video-notice";

const cache = tables.chatStateCache;
const RESULT = "openwaka:video-result", SENDING = "openwaka:video-sending";
const expiresAt = () => new Date(Date.now() + 26 * 3_600_000);
const byKey = (prefix: string, key: string) => and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, key));
type Recipient = { auth: SessionAuthContext; audience: string };
type Video = { status: "completed"; url: string } | { status: "failed" | "cancelled"; charged: boolean };

const copy = {
  en: ["Your video is ready.", "The video could not be generated.", "The video was cancelled.", "Credits were charged for this video.", "No credits were charged for this video."],
  zh: ["你的视频已生成。", "视频生成失败。", "视频生成已取消。", "这条视频已扣积分。", "这条视频没有扣积分。"],
  "pt-BR": ["Seu vídeo está pronto.", "Não foi possível gerar o vídeo.", "A geração do vídeo foi cancelada.", "Foram cobrados créditos pelo vídeo.", "Nenhum crédito foi cobrado pelo vídeo."],
  de: ["Ihr Video ist fertig.", "Das Video konnte nicht erstellt werden.", "Die Videoerstellung wurde abgebrochen.", "Für dieses Video wurde Guthaben abgebucht.", "Für dieses Video wurde kein Guthaben abgebucht."],
} satisfies Record<Locale, string[]>;

function notice(video: Video, locale: Locale) {
  const [ready, failed, cancelled, charged, free] = copy[locale];
  return video.status === "completed" ? ready + "\n\n" + video.url
    : (video.status === "failed" ? failed : cancelled) + (locale === "zh" ? "" : " ") + (video.charged ? charged : free);
}

// Only the output fields of the video API. Never forward the request, an input frame or a provider error to chat.
function videoOf(jobId: string, data: unknown, charged: boolean): Video | undefined {
  const body = record(data);
  if (body?.id !== jobId || (body.object !== undefined && body.object !== "video.generation")) return;
  if (body.status === "failed" || body.status === "cancelled") return { status: body.status, charged };
  if (body.status !== "completed") return;
  const result = record(body.result);
  const task = record(result?.task);
  for (const output of [record(result?.content), record(task?.content), record(result?.output), result]) {
    const url = output?.video_url ?? output?.url;
    if (typeof url !== "string" || /[\s<>\\`]/.test(url)) continue;
    const parsed = URL.parse(url);
    if (parsed?.protocol === "https:" && !parsed.username && !parsed.password) return { status: "completed", url };
  }
}

/** The winning settlement may precede the credit stop. Keep only its sealed outcome, never the original query. */
export async function keepVideoResult(tx: Database, jobId: string, data: unknown, chargedMicros: number) {
  const video = videoOf(jobId, data, chargedMicros > 0);
  if (!video) {
    console.warn("Missing final video result", { jobId });
    return;
  }
  let value;
  try {
    value = sealChannelSecret(JSON.stringify(video));
  } catch {
    console.warn("Could not protect the video result", { jobId });
    return;
  }
  await tx.insert(cache).values({ keyPrefix: RESULT, cacheKey: jobId, value, expiresAt: expiresAt() }).onConflictDoNothing();
}

/** Only the interrupted member turn can arm delivery. Someone retrying in the same chat cannot redirect its output. */
export async function waitForVideo({ session, view }: HookContext, turnId: string) {
  const { current: auth } = session.auth;
  const scope = memberScope(session.auth);
  if (!auth || !scope?.userId || !scope.memberId || session.parent || automatedTurn(session.auth) || auth.attributes.eventRunId) return false;
  const anchor = chargeAnchorId(session.auth, session.id, turnId)!;
  const job = await db.query.aisaAsyncJob.findFirst({
    where: { organizationId: scope.orgId, anchorMessageId: anchor, status: { ne: "expired" }, RAW: j => sql`starts_with(${j.jobId}, 'video_task_')` },
    columns: { jobId: true },
  });
  if (!job || repliedInFull(view, turnId)) return false;
  const { audience } = await readersOf(auth);
  if (!audience || audience === "changed" || !reminderChatOf(auth)) return false;
  const attributes = Object.fromEntries(Object.entries(auth.attributes).filter(([name]) =>
    /^(orgId|userId|memberId|threadId|waUserId|telegramUserId|telegramBoundAt|imessageThreadId|imessageHandle|emailSender|emailThreadId|webThreadId|webAudience|webParticipant|slack.*|teams.*)$/.test(name)));
  const value = sealChannelSecret(JSON.stringify({ auth: { ...auth, attributes }, audience } satisfies Recipient));
  return writeTaskSessionState(auth.attributes.webThreadId, session.id, tx =>
    tx.insert(cache).values({ keyPrefix: VIDEO_STOP, cacheKey: anchor, value, expiresAt: expiresAt() }).onConflictDoNothing());
}

type Ready = {
  jobId: string; organizationId: string; createdByUserId: string; channelId: string; platform: string; recipient: string; result: string;
};

/** Check access before claiming the post. A provider timeout after sending is not a refusal and must not cause a replay. */
async function deliver(row: Ready, post: typeof postVideoNotice) {
  // Rotate even an unreachable destination to the back of the queue so it cannot starve other jobs.
  await db.update(cache).set({ updatedAt: new Date() }).where(byKey(RESULT, row.jobId));
  const { auth, audience } = JSON.parse(openChannelSecret(row.recipient)) as Recipient;
  const result = JSON.parse(openChannelSecret(row.result)) as Video;
  const { jobId, organizationId: orgId, createdByUserId: userId } = row;
  const scope = memberScope({ current: auth });
  const chat = reminderChatOf(auth);
  if (!scope || scope.orgId !== orgId || scope.userId !== userId || !scope.memberId || !chat ||
    row.platform !== chat.platform || row.channelId !== chat.channelId || (await readersOf(auth)).audience !== audience) return;
  const member = await db.query.member.findFirst({
    where: { id: scope.memberId, organizationId: orgId, userId }, columns: { id: true }, with: { user: { columns: { locale: true } } },
  });
  if (!member) return;
  const text = notice(result, isLocale(member.user.locale) ? member.user.locale : "en");
  const claim = await db.update(cache).set({ keyPrefix: SENDING }).where(and(byKey(RESULT, jobId), gt(cache.expiresAt, new Date()))).returning({ id: cache.cacheKey });
  if (!claim.length) return;
  let outcome = "sent";
  try {
    await post(auth, chat, text, "video:" + jobId);
  } catch (error) {
    // Web history checks the stable message id before appending. Other channels need an explicit refusal.
    const refused = chat.platform === "web" || error instanceof RefusedDelivery || error instanceof SlackRateLimited;
    outcome = refused ? "failed" : "unconfirmed";
    console.warn("Video delivery did not finish", { jobId, channel: chat.platform, outcome });
    if (refused) await db.update(cache).set({ keyPrefix: RESULT, updatedAt: new Date() }).where(byKey(SENDING, jobId));
  }
  if (outcome === "sent") await db.delete(cache).where(byKey(SENDING, jobId));
  captureProductEvent("waka_reply_delivery_finished", { orgId, userId, source: "system", key: "video:" + jobId + ":" + outcome },
    { channel: chat.platform, outcome, retry_count: 0 });
}

/** A settled result alone never sends anything. Match its original turn, team and member, even when the read came from another chat. */
export async function deliverStoppedVideos(post = postVideoNotice) {
  await db.delete(cache).where(and(inArray(cache.keyPrefix, [RESULT, VIDEO_STOP, SENDING]), lt(cache.expiresAt, new Date())));
  const rows = await db.execute<Ready>(sql`
    SELECT j."jobId", j."organizationId", m."createdByUserId", c."channelId", c.platform, s.value AS recipient, r.value AS result
    FROM chat_state_cache s
    JOIN aisa_async_job j ON j."anchorMessageId" = s.cache_key AND j.status = 'settled'
    JOIN chat_state_cache r ON r.key_prefix = ${RESULT} AND r.cache_key = j."jobId"
    JOIN message m ON m.id = j."anchorMessageId" AND m."organizationId" = j."organizationId"
    JOIN chat c ON c.id = m."chatId" AND c."organizationId" = j."organizationId"
    WHERE s.key_prefix = ${VIDEO_STOP} AND s.expires_at > now() AND r.expires_at > now()
    ORDER BY r.updated_at LIMIT 20
  `, "objects");
  await Promise.all(rows.map(row => deliver(row, post).catch(() => console.warn("Could not prepare video delivery", { jobId: row.jobId }))));
}
