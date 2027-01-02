import { createPrivateKey } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { db, jobPrefix, parseWebThreadId, tables } from "@waka/db";
import type { JobTask } from "@waka/protocol/api";
import { newsOf, type News } from "@waka/protocol/news";
import { runProblemText } from "@waka/protocol/run-problem";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { SignJWT } from "jose";

import { afterResponse } from "./after-response";
import { captureProductEvent } from "./analytics/product-server";
import { reasonParts } from "./channel-view";
import { logEvent } from "./event-log";
import { readJob, shownTitle, type JobRecord } from "./jobs";
import { isLocale } from "./locale";

const { chatStateCache: cache, pushDevice, session } = tables;

/** The app's ID in apps/client/nsh.json. */
const APP_ID = "com.openwaka.client";
/**
 * Apple finds an app from its store or TestFlight on the first server, and one that a developer put on a phone on the second.
 * Both speak only HTTP/2, which `fetch` does in Node 26 and did not in Node 24.
 */
const APPLE = ["https://api.push.apple.com", "https://api.sandbox.push.apple.com"];
/** Apple refuses a signature that is older than an hour, and one that changes every few minutes. */
const SIGNATURE_MS = 40 * 60_000;
/** A phone on which nobody has opened the app for this long gets nothing more. Conversations end after the same time. */
const PHONE_MS = 90 * 24 * 60 * 60_000;
/** How long somebody who looks at the conversation has to read a message there. A page reads it right after it has streamed. */
const READ_MS = 5_000;

type Member = { organizationId: string; userId: string };
type Phone = { token: string; createdAt: Date };
/** `thread` is the job that a press opens, or "chat" for the member's main chat. */
type Notice = News & { thread: string; about: "message" | "failure" };

/** The key of the Apple developer account that the app belongs to. Without one, Waka notifies no phone. */
export function appleKey() {
  const keyId = process.env.APNS_KEY_ID?.trim(), teamId = process.env.APNS_TEAM_ID?.trim();
  const key = process.env.APNS_PRIVATE_KEY?.trim().replaceAll("\\n", "\n");
  return keyId && teamId && key ? { keyId, teamId, key } : null;
}

let signed: { value: Promise<string>; at: number } | undefined;

/** One for all phones, also for those that are notified at the same time. */
function signature() {
  if (!signed || Date.now() - signed.at > SIGNATURE_MS) {
    const { keyId, teamId, key } = appleKey()!, at = Date.now();
    signed = { at, value: new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: keyId }).setIssuer(teamId).setIssuedAt(Math.floor(at / 1000)).sign(createPrivateKey(key)) };
  }
  return signed.value;
}

/** What Apple did with a notice. A phone that has the app no longer is forgotten. */
async function send({ token, createdAt }: Phone, { thread, title, body }: Notice): Promise<"accepted" | "gone" | "failed"> {
  const request = {
    method: "POST",
    headers: {
      authorization: "bearer " + await signature(), "apns-topic": APP_ID, "apns-push-type": "alert",
      // What is new in a conversation takes the place of what was new there before.
      "apns-collapse-id": thread,
    },
    body: JSON.stringify({ aps: { alert: { title, body }, sound: "default", "thread-id": thread } }),
  };
  let refusal: { reason?: string; timestamp?: number } = {};
  for (const server of APPLE) {
    const response = await fetch(`${server}/3/device/${token}`, { ...request, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (response?.ok) return "accepted";
    refusal = await response?.json().catch(() => null) ?? { reason: response ? `http_${response.status}` : "network" };
    if (refusal.reason !== "BadDeviceToken") break;
  }
  // Apple says when it noticed that the app is gone. Somebody may have put it back since.
  const gone = refusal.reason === "BadDeviceToken" ? createdAt : refusal.timestamp && new Date(refusal.timestamp);
  if (gone && (await db.delete(pushDevice).where(and(eq(pushDevice.token, token), lte(pushDevice.createdAt, gone)))).rowCount) return "gone";
  logEvent("channel.send_failed", { platform: "ios", reason: refusal.reason }, "ERROR");
  return "failed";
}

/** The phones on which this member has this team open in the app. */
const phonesOf = ({ organizationId, userId }: Member): Promise<Phone[]> =>
  db.select({ token: pushDevice.token, createdAt: pushDevice.createdAt }).from(pushDevice).innerJoin(session, eq(session.id, pushDevice.sessionId))
    .where(and(eq(session.userId, userId), eq(session.activeOrganizationId, organizationId), gt(pushDevice.createdAt, new Date(Date.now() - PHONE_MS))));

const notify = ({ organizationId, userId }: Member, phones: Phone[], notice: Notice) => Promise.all(phones.map(async (phone) => {
  const outcome = await send(phone, notice);
  captureProductEvent("waka_phone_notified", { orgId: organizationId, userId, source: "system" }, { about: notice.about, outcome });
}));

/** Whatever Waka does goes on without waiting for a phone, and never fails because of one. */
function behind(task: () => Promise<unknown>) {
  if (appleKey()) afterResponse(() => task().then(() => {}, () => console.warn("Could not notify a phone")));
}

/** Up to when somebody has just read the member's main chat (`history` in apps/web/agent/channels/web.ts). */
async function mainChatRead(threadId: string): Promise<string> {
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(eq(cache.keyPrefix, "web"), eq(cache.cacheKey, "present:" + threadId)));
  return row ? JSON.parse(row.value) : "";
}

/** Tells the member's phones what Waka wrote in a web conversation of theirs, unless it is read there first. The app shows no goals. */
export function pushMessage(threadId: string, at: Date, markdown: string) {
  const web = parseWebThreadId(threadId);
  if (!web || web.conversation) return;
  const { memberId, jobId } = web;
  behind(async () => {
    const member = await db.query.member.findFirst({ where: { id: memberId }, columns: { organizationId: true, userId: true } });
    const phones = member ? await phonesOf(member) : [];
    if (!member || !phones.length) return;
    await pause(READ_MS);
    const job = jobId ? await readJob(memberId, jobId) : null;
    if (jobId && !job) return; // Deleted meanwhile.
    if ((job ? job.openedAt ?? "" : await mainChatRead(threadId)) >= at.toISOString()) return;
    const news = newsOf(markdown, job?.title ?? "Setall");
    if (news) await notify(member, phones, { ...news, thread: jobId ?? "chat", about: "message" });
  });
}

/**
 * Tells the person who made a task why a run of it brought no result, when the result was for another app. That app may be the
 * very one that Waka cannot reach. In the member's own conversation Waka writes what went wrong.
 */
export function pushFailure(run: { reminderId: string } | { turnId: string }, reason: string) {
  behind(async () => {
    const task = await db.query.reminder.findFirst({
      // Goals and automatic memory are no jobs of the app's.
      where: { ...("turnId" in run ? { occurrences: { messageId: run.turnId } } : { id: run.reminderId }), capMicros: { isNull: true }, executionMode: "turn" },
      columns: { id: true, title: true, organizationId: true },
      with: { chat: { columns: { platform: true } }, createdBy: { columns: { id: true, locale: true } } },
    });
    const channel = (task?.chat?.platform ?? "whatsapp") as JobTask["channel"];
    if (!task?.createdBy || channel === "web") return;
    const { organizationId, createdBy: { id: userId, locale } } = task;
    const phones = await phonesOf({ organizationId, userId });
    const member = phones.length ? await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } }) : null;
    if (!member) return;
    // The job whose conversation set the task up.
    const [job] = await db.select({ id: cache.cacheKey, value: cache.value }).from(cache)
      .where(and(eq(cache.keyPrefix, jobPrefix(member.id)), sql`${cache.value}::jsonb ->> 'taskId' = ${task.id}`));
    await notify({ organizationId, userId }, phones, {
      thread: job?.id ?? task.id, about: "failure",
      title: shownTitle(job?.id ?? task.id, job ? JSON.parse(job.value) as JobRecord : null, task),
      body: runProblemText(reasonParts(reason).code, channel, isLocale(locale) ? locale : "en"),
    });
  });
}
