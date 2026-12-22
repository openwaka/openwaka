import { db, enqueueEvent, finishEventRun, openChannelSecret, startEventRun, tables } from "@waka/db";
import { and, eq, isNull, or } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { authenticatedPayload, eventPrompt } from "./event-payload";
import { readableSlackSource, slackEventMessage } from "./slack-event-access";
import { memberAuth } from "./whatsapp-auth";

type Send = RouteHandlerArgs["to"];

export async function dispatchEvents(to: Send, runs: readonly { id: string }[], payload: string) {
  await Promise.all(runs.map(async ({ id }) => {
    try {
      const job = await startEventRun(id);
      if (!job) return;
      const { threadId, memberId, userId, item } = job;
      const personal = item.visibility === "personal";
      // Reuse scheduled session isolation, billing and approval rules. There is no calendar occurrence or task memory.
      const auth = memberAuth("waka-web", {
        orgId: item.organizationId, userId: personal ? userId : null, memberId: personal ? memberId : null,
      }, {
        eventRunId: id, scheduledOccurrenceId: id, scheduledSegmentId: job.segmentId, scheduledTurnId: job.turnId,
        scheduledContextMode: "task", scheduledVisibility: item.visibility, scheduledRecipientMemberId: memberId,
        scheduledChatId: job.chatId, scheduledPlatform: "web", webThreadId: threadId, threadId, webRecipientUserId: userId,
      });
      const { default: web } = await import("../channels/web");
      await to(web, { threadId }).send(eventPrompt(item, payload), { title: item.title, auth, turnPolicy: "queue" });
    } catch {
      const failed = await finishEventRun(id, "failed", "Could not start the event run.");
      if (failed) captureProductEvent("waka_event_run_finished", {
        orgId: failed.organizationId, key: id, source: "agent",
      }, { status: "failed" });
    }
  }));
}

export async function receiveWebhook(request: Request, { params, to, waitUntil }: Pick<RouteHandlerArgs, "params" | "to" | "waitUntil">) {
  const source = await db.query.eventSource.findFirst({
    where: { id: params.sourceId, kind: "webhook" },
    columns: { organizationId: true, status: true, webhookSecretSealed: true, webhookAuthMode: true },
  });
  if (!source?.webhookSecretSealed || !source.webhookAuthMode) return new Response(null, { status: 404 });
  const body = await authenticatedPayload(request, source.webhookAuthMode, openChannelSecret(source.webhookSecretSealed));
  if (body instanceof Response) return body;
  if (source.status !== "active") return new Response(null, { status: 409 });
  const { runs, status } = await enqueueEvent(source.organizationId, params.sourceId, Buffer.byteLength(body));
  if (runs.length) waitUntil(dispatchEvents(to, runs, body).catch(() => console.warn("Event dispatch unavailable")));
  return new Response(null, { status, headers: status === 429 ? { "Retry-After": "60" } : undefined });
}

export async function receiveSlackMessage(
  to: Send, connection: { organizationId: string; slackTeamId: string; botUserId: string }, event: unknown,
) {
  const { organizationId, slackTeamId, botUserId } = connection;
  const message = slackEventMessage(event, botUserId);
  if (!message) return;
  const s = tables.eventSource;
  const matches = await db.select({ id: s.id, memberId: s.ownerMemberId, types: s.slackEventTypes }).from(s).where(and(
    eq(s.organizationId, organizationId), eq(s.status, "active"), eq(s.kind, "slack_channel"), eq(s.slackTeamId, slackTeamId),
    or(eq(s.slackChannelId, message.channel), isNull(s.slackChannelId)),
  ));
  const checks = new Map<string, ReturnType<typeof readableSlackSource>>();
  const payload = JSON.stringify(message);
  await Promise.all(matches.map(async ({ id, memberId, types }) => {
    if (!memberId || !types?.includes("message")) return;
    const access = checks.get(memberId) ?? readableSlackSource(organizationId, memberId, message.channel, slackTeamId, { useCache: true });
    checks.set(memberId, access);
    if (!await access.catch(() => null)) return;
    const { runs } = await enqueueEvent(organizationId, id, Buffer.byteLength(payload));
    await dispatchEvents(to, runs, payload);
  }));
}
