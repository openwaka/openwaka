import { syncSubscription } from "../../lib/app-subscriptions";
import { db, enqueueEvent, finishEventRun, openChannelSecret, startEventRun, startSlackEventTurn, tables } from "@waka/db";
import { and, eq, isNull, or } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { authenticatedPayload, eventPrompt } from "./event-payload";
import { runEventScript } from "./event-script";
import { openEventDm, postEventDm } from "./slack-dm";
import { readableSlackSource, slackEventMessage } from "./slack-event-access";
import { memberAuth } from "./whatsapp-auth";

type Send = RouteHandlerArgs["to"];
type Job = NonNullable<Awaited<ReturnType<typeof startEventRun>>>;
const SLACK_UNAVAILABLE = "Slack DM delivery unavailable.";

async function settle(
  id: string,
  status: "completed" | "failed" | "skipped",
  error?: string | null,
  output?: string,
  options?: { countFailure?: boolean },
) {
  const run = await finishEventRun(id, status, error, output, { ...options, sync: syncSubscription });
  if (run) captureProductEvent("waka_event_run_finished", {
    orgId: run.organizationId, key: id, source: "agent",
  }, { status, handler_type: run.handlerType });
}

/** Whether a run still waits for its reply. It may have been given up on, or its handler deleted, while it was busy. */
export async function eventRunLive(id: string) {
  return !!await db.query.eventHandlerRun.findFirst({ where: { id, status: "running" }, columns: { id: true } });
}

/** Settle an agent run that replied in Slack. The channel has already marked the reply as delivered or failed. */
export async function settleSlackEventRun(attrs: Record<string, unknown> | undefined, completed: boolean) {
  const { eventRunId, scheduledSegmentId } = attrs ?? {};
  if (typeof eventRunId !== "string" || typeof scheduledSegmentId !== "string") return;
  const reply = completed && await db.query.message.findFirst({ where: { id: scheduledSegmentId }, columns: { status: true } });
  const error = !reply ? "Event run failed." : reply.status === "failed" ? SLACK_UNAVAILABLE : null;
  await settle(eventRunId, error ? "failed" : "completed", error);
}

/** Run a script handler and send what it prints to its creator. No model is called, so the run uses no credits. */
async function runScript(id: string, { item, userId, memberId, sourceKind }: Job, payload: string, run: typeof runEventScript) {
  const result = await run({ scriptSource: item.scriptSource!, payload });
  if (!result.ok) {
    // Python tracebacks may quote the event, including private mail. Keep them out of app run history.
    const error = sourceKind === "app" && result.exitCode !== null ? "Script exited with code " + result.exitCode + "." : result.error;
    return settle(id, "failed", error, undefined, { countFailure: !result.unavailable });
  }
  if (!result.output) return settle(id, "skipped", null, "No output.");
  if (!await eventRunLive(id)) return;
  const slack = item.deliveryChannel === "slack_dm";
  try {
    if (slack) await postEventDm({ organizationId: item.organizationId, memberId, userId, title: item.title }, result.output);
    else {
      const { deliverEventScriptReply } = await import("../channels/web");
      await deliverEventScriptReply({
        organizationId: item.organizationId, userId, memberId, runId: id, title: item.title, output: result.output,
      });
    }
  } catch {
    return settle(id, "failed", slack ? SLACK_UNAVAILABLE : "Could not deliver the script result.");
  }
  await settle(id, "completed", null, sourceKind === "app" ? undefined : result.output.slice(0, 500));
}

/** Where an agent run replies: the web chat recorded when it started, or the creator's Slack DM, which Slack finds now. */
async function agentChat(id: string, job: Job) {
  if (job.chat) return { ...job.chat, dm: null };
  const { item, memberId, userId } = job;
  const dm = await openEventDm({ organizationId: item.organizationId, memberId, userId, title: item.title });
  return { ...await startSlackEventTurn(id, job, dm.channelId), dm };
}

async function startAgent(to: Send, id: string, job: Job, payload: string) {
  const { item, memberId, userId } = job;
  const chat = await agentChat(id, job).catch(() => null);
  if (!chat) return settle(id, "failed", SLACK_UNAVAILABLE);
  const { dm } = chat;
  const personal = item.visibility === "personal";
  // Reuse scheduled session isolation, billing and approval rules. There is no calendar occurrence or task memory.
  const auth = memberAuth(dm ? "waka-slack" : "waka-web", {
    orgId: item.organizationId, userId: personal ? userId : null, memberId: personal ? memberId : null,
  }, {
    eventRunId: id, scheduledOccurrenceId: id, scheduledSegmentId: job.segmentId, scheduledTurnId: job.turnId,
    scheduledContextMode: "task", scheduledVisibility: item.visibility, scheduledRecipientMemberId: memberId,
    scheduledChatId: chat.id, scheduledPlatform: dm ? "slack" : "web", threadId: chat.threadId,
    ...(dm ? { slackTeamId: dm.slackTeamId, eventHeading: dm.heading } : { webThreadId: chat.threadId, webRecipientUserId: userId }),
  });
  const options = { title: item.title, auth, turnPolicy: "queue" as const };
  if (dm) {
    const { default: slack } = await import("../channels/slack");
    await to(slack, { channelId: dm.channelId }).send(eventPrompt(item, payload, job.appAccount), options);
  } else {
    const { default: web } = await import("../channels/web");
    await to(web, { threadId: chat.threadId }).send(eventPrompt(item, payload, job.appAccount), options);
  }
}

export async function dispatchEvents(
  to: Send, runs: readonly { id: string }[], payload: string, { runScript: run = runEventScript }: { runScript?: typeof runEventScript } = {},
) {
  await Promise.all(runs.map(async ({ id }) => {
    try {
      const job = await startEventRun(id, syncSubscription);
      if (!job) return;
      await (job.item.handlerType === "script" ? runScript(id, job, payload, run) : startAgent(to, id, job, payload));
    } catch {
      await settle(id, "failed", "Could not start the event run.");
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
