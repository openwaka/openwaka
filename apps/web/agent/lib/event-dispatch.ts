import { createHash } from "node:crypto";
import { syncSubscription } from "../../lib/app-subscriptions";
import { claimTeamsEvent, db, enqueueEvent, receivedSlackWebGoal, finishEventRun, goalEventIds, resolveScheduledTarget, WHATSAPP_AWAITING_REPLY, openChannelSecret, startEventRun, startSlackEventTurn, tables } from "@waka/db";
import { and, eq, isNull, or } from "drizzle-orm";
import { calls } from "eve/events";
import type { RouteHandlerArgs } from "eve/channels";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { emailLocale } from "../../lib/locale";
import { telegramBotToken } from "../../lib/telegram-bot";
import { postGoalPaused } from "./goals";
import { dispatchScheduledTurn, scheduledAuth, type SlackGoalMessage } from "./scheduled-run";
import { failureCopy, finishScheduledRun } from "./scheduled-result";
import { recordScheduledReply } from "./scheduled-delivery";
import { eventChannelTarget } from "./event-destination";
import { deliverPrivately } from "./skill-review";
import { postSlackChannelMessage, reviewSlackPost } from "./slack-external-review";
import { authenticatedPayload, eventPrompt } from "./event-payload";
import { runEventScript } from "./event-script";
import { openEventDm, postEventDm } from "./slack-dm";
import { checkSlackWatches } from "./slack-goal-access";
import { slackWebhookContext } from "./slack-webhook";
import { slackEventMessage } from "./slack-event-access";
import { record } from "./tool-support";
import { patientTeamsCheck } from "./teams-channel-members";
import { teamsChannelReaders, teamsEventMessage } from "./teams-event-access";
import { deliverTeamsRun, teamsRunHandle } from "./teams-scheduled";
import { memberAuth } from "./whatsapp-auth";

type Send = RouteHandlerArgs["to"];
type Job = Exclude<NonNullable<Awaited<ReturnType<typeof startEventRun>>>, { pausedGoalId: string }>;
const SLACK_UNAVAILABLE = "Slack DM delivery unavailable.";

async function settle(
  id: string,
  status: "completed" | "failed" | "skipped",
  error?: string | null,
  output?: string,
  options?: { countFailure?: boolean; delivery?: boolean },
) {
  const run = await finishEventRun(id, status, error, output, { ...options, sync: syncSubscription });
  if (run) captureProductEvent("waka_event_run_finished", {
    orgId: run.organizationId, key: id, source: "agent",
  }, { status, handler_type: run.handlerType });
  if (run?.failures === 1 && status === "failed" && options?.delivery) {
    const handler = await db.query.eventHandler.findFirst({ where: { id: run.handlerId, deliveryChannel: "chat" },
      columns: { createdByUserId: true, title: true, targetChatId: true } });
    // Teams may be the only place this person can read.
    const chat = handler?.targetChatId ? await db.query.chat.findFirst({ where: { id: handler.targetChatId, platform: "teams" }, columns: { platform: true } }) : null;
    if (handler) await privateEventNotice(id, run.organizationId, { ...handler, platform: chat?.platform }, "delivery");
  }
  if (run?.paused) await noticePausedHandler({ ...run, id });
}

/** Tell the creator that failures paused the handler, or it would stop without a word. A goal's handler is not in Automations. */
export async function noticePausedHandler({ id, handlerId, organizationId }: { id: string; handlerId: string; organizationId: string }) {
  try {
    const handler = await db.query.eventHandler.findFirst({ where: { id: handlerId, organizationId, reminderId: { isNull: true } },
      columns: { createdByUserId: true, title: true, targetChatId: true } });
    if (!handler) return;
    const chat = handler.targetChatId ? await db.query.chat.findFirst({ where: { id: handler.targetChatId, organizationId }, columns: { platform: true } }) : null;
    await privateEventNotice(id + ":paused", organizationId, { ...handler, platform: chat?.platform }, "paused");
  } catch {
    console.warn("Could not send a notice about a paused event handler");
  }
}

/** Tell the creator in web chat, by Slack DM and, if the handler reports to WhatsApp, Telegram, iMessage or Teams, in their own chat there too. */
export async function privateEventNotice(
  id: string, organizationId: string, handler: { createdByUserId: string | null; title: string; platform?: string | null }, reason: "delivery" | "page" | "paused" | "silent",
) {
  if (!handler.createdByUserId) return;
  const actor = { organizationId, userId: handler.createdByUserId };
  const member = await db.query.member.findFirst({ where: actor, columns: { id: true }, with: { user: { columns: { locale: true } } } });
  if (!member) return;
  const notice = failureCopy[emailLocale(member.user.locale)][reason](handler.title);
  const recipient = { ...actor, memberId: member.id, title: handler.title };
  const { platform } = handler;
  await Promise.allSettled([
    import("../channels/web").then(web => web.deliverEventScriptReply({ ...recipient, runId: id, output: notice })),
    postEventDm(recipient, notice),
    (platform === "whatsapp" || platform === "telegram" || platform === "imessage" || platform === "teams") && deliverPrivately(platform, recipient, notice),
  ]);
}

/** Whether a run still waits for its reply. It may have been given up on, or its handler deleted, while it was busy. */
export async function eventRunLive(id: string, segmentId?: string) {
  const run = await db.query.eventHandlerRun.findFirst({
    where: { id, status: "running" }, columns: { handlerId: true, turnMessageId: true },
  });
  if (!run || !segmentId) return !!run;
  if (!run.turnMessageId) return false;
  const segment = await db.query.message.findFirst({
    where: { id: segmentId, turnId: run.turnMessageId, status: "unknown" }, columns: { chatId: true },
  });
  if (!segment) return false;
  const handler = await db.query.eventHandler.findFirst({
    where: { id: run.handlerId }, columns: { deliveryChannel: true, targetChatId: true, status: true },
  });
  if (handler?.deliveryChannel === "slack_dm" && (await db.query.chat.findFirst({
    where: { id: segment.chatId, platform: "slack", chatType: "p2p" }, columns: { id: true },
  }))) return true;
  if (handler?.deliveryChannel === "chat" && handler.targetChatId === segment.chatId && handler.status === "active") return true;
  await finishScheduledRun(segmentId, "destination_changed");
  return false;
}

const failures: Record<string, string> = {
  destination_changed: "The event destination changed or is unavailable. Choose a chat again.",
  telegram_not_linked: "Telegram is no longer linked. Check Chat apps.",
  telegram_not_configured: "Telegram is not configured.",
  whatsapp_not_linked: "WhatsApp is no longer linked. Check Chat apps.",
  whatsapp_not_paired: "The WhatsApp number changed or is unavailable.",
  whatsapp_region_unavailable: "WhatsApp is unavailable in this region.",
  whatsapp_window_closed: "The WhatsApp reply window is closed.",
  imessage_not_linked: "iMessage is no longer linked. Check Chat apps.",
  imessage_not_configured: "iMessage is not configured.",
  teams_recipient_unavailable: "Could not check the Teams conversation, or this result can no longer go there. Make sure Teams is connected, the creator and Setall are in it, and no one from outside is.",
  teams_send_failed: "Teams refused the result.",
  teams_delivery_unknown: "Teams did not confirm that the result arrived. Check the conversation.",
  slack_installation_changed: "Slack was reinstalled. Select the channel again.",
  slack_not_configured: "Slack is disconnected. Check Chat apps.",
  slack_member_unavailable: "Could not verify the creator’s Slack account.",
  slack_channel_unavailable: "The selected Slack channel is unavailable or has changed.",
  channel_archived: "The Slack channel is archived.",
  not_in_channel: "Check that Setall and the creator still belong to the Slack channel.",
  slack_task_audience_unavailable: "Could not verify Slack channel access or membership.",
  slack_unavailable: "Slack did not answer the check of who can read the channel. This is usually temporary.",
  slack_external_paused: "Posting to external Slack channels is paused.",
  slack_preview_failed: "Could not deliver the Slack preview.",
};

function deliveryError(reason: unknown) {
  const code = reason instanceof Error ? reason.message : String(reason);
  return failures[code] ?? "Could not deliver the event result. Check Chat apps.";
}

export function silentEvent(attrs: Record<string, unknown>, view: Parameters<typeof calls>[0], turnId: string) {
  return attrs.pageWatch && calls(view, { turnId, name: "no_reply" }).some(call => call.state === "completed") ? "No output." : undefined;
}

/** Settle a chat delivery. The channel has already marked the reply as delivered or failed. A delivered reply counts even if the turn was cancelled after it. */
export async function settleChatEventRun(attrs: Record<string, unknown> | undefined, completed: boolean, output?: string) {
  const { eventRunId, scheduledSegmentId } = attrs ?? {};
  if (typeof eventRunId !== "string" || typeof scheduledSegmentId !== "string") return;
  const row = await db.query.message.findFirst({ where: { id: scheduledSegmentId }, columns: { status: true, error: true } });
  if (row?.error === WHATSAPP_AWAITING_REPLY) return settle(eventRunId, "completed", null, "Queued for WhatsApp delivery.");
  // Teams closes the receipt of everything it delivered. One still open was not sent because the automation moved, or may not have arrived.
  const open = attrs?.scheduledPlatform === "teams" && row?.status === "unknown" && (row.error ?? (completed && "destination_changed"));
  if (open === "destination_changed") await finishScheduledRun(scheduledSegmentId, open);
  const reply = (completed || row?.status === "done" || open) && row;
  if (!reply) await finishScheduledRun(scheduledSegmentId, "eve_turn_cancelled");
  const dm = typeof attrs?.threadId === "string" && attrs.threadId.startsWith("D");
  const error = !reply ? "Event run failed." : reply.status !== "failed" && !open ? null : dm ? SLACK_UNAVAILABLE : deliveryError(open || reply.error);
  await settle(eventRunId, error ? "failed" : "completed", error, error ? undefined : output, { delivery: completed });
}

async function privateDelivery(id: string, job: Job) {
  const { item, chat, memberId, segmentId, turnId } = job;
  if (!chat || !await eventRunLive(id, segmentId)) throw new Error("destination_changed");
  const result = await resolveScheduledTarget({ ...item, chatId: chat.id, executionMode: "turn" });
  if (!result.ok) throw new Error(result.reason);
  const { target } = result;
  if (target.platform === "slack" || target.platform === "web") throw new Error("destination_changed");
  const auth = await scheduledAuth(target, item.visibility, {
    ...(job.pageWatch && { pageWatch: "true" }), eventRunId: id, eventTitle: item.title, scheduledOccurrenceId: id, scheduledSegmentId: segmentId, scheduledTurnId: turnId,
    scheduledContextMode: "task", scheduledVisibility: item.visibility, scheduledRecipientMemberId: memberId,
    scheduledChatId: chat.id, scheduledPlatform: target.platform, threadId: chat.threadId,
  });
  return { target, auth };
}

async function sendPrivateScript(id: string, job: Job, text: string) {
  const { target, auth } = await privateDelivery(id, job);
  if (target.platform === "whatsapp") {
    const { configuredWhatsapp, deliverWhatsapp } = await import("../channels/whatsapp");
    const bridge = await configuredWhatsapp();
    if (!bridge) throw new Error("whatsapp_not_paired");
    await recordScheduledReply(auth, target.threadId, text,
      (value, authorize) => deliverWhatsapp(target.threadId, { markdown: value }, authorize), bridge.scheduledDelivery);
  } else if (target.platform === "teams") {
    const { replyParts } = await import("./teams-messaging");
    // The script has finished, so a brief Teams outage must not lose its result.
    const { value: handle } = await patientTeamsCheck(() => teamsRunHandle(auth).catch(() => undefined));
    if (!handle) throw new Error("teams_recipient_unavailable");
    await deliverTeamsRun(auth, handle, replyParts(text), text);
  } else if (target.platform === "imessage") {
    const { deliverScheduledImessage } = await import("../channels/imessage");
    await deliverScheduledImessage(auth, job.segmentId, text, id, target.threadId);
  } else {
    const { deliverScheduledTelegram } = await import("../channels/telegram");
    const { createTelegramAdapter } = await import("@chat-adapter/telegram");
    const adapter = createTelegramAdapter({ botToken: telegramBotToken()!, longMessages: "split" });
    await deliverScheduledTelegram(auth, job.segmentId, text, id, target.telegramUserId,
      value => adapter.postMessage(target.threadId, { markdown: value }));
  }
  await settleChatEventRun(auth.attributes, true, job.sourceKind === "app" ? undefined : text.slice(0, 500));
}

/** Run a script handler and deliver only its final output. No model is called, so the run uses no credits. */
async function runScript(id: string, job: Job, payload: string, run: typeof runEventScript) {
  const { item, userId, memberId, sourceKind } = job;
  const privateChat = item.deliveryChannel === "chat" && job.chat;
  if (privateChat) await privateDelivery(id, job);
  else if (item.deliveryChannel === "chat") await eventChannelTarget(item, userId, memberId);
  const result = await run({ scriptSource: item.scriptSource!, payload });
  if (privateChat && (!result.ok || !result.output)) await finishScheduledRun(job.segmentId, result.ok ? null : "script_failed");
  if (!result.ok) {
    // Python tracebacks may quote the event, including private mail. Keep them out of app run history.
    const error = sourceKind === "app" && result.exitCode !== null ? "Script exited with code " + result.exitCode + "." : result.error;
    return settle(id, "failed", error, undefined, { countFailure: !result.unavailable });
  }
  if (!result.output) return settle(id, "skipped", null, "No output.");
  if (!await eventRunLive(id)) return;
  if (privateChat) return sendPrivateScript(id, job, result.output);
  const slack = item.deliveryChannel === "slack_dm";
  try {
    if (item.deliveryChannel === "chat") {
      const { review, channelId, connection, slackUserId } = await eventChannelTarget(item, userId, memberId);
      if (review) {
        if (!await reviewSlackPost({ orgId: item.organizationId, userId, memberId, slackUserId, channelId,
          eventRunId: id, connectionId: connection.id, teamId: connection.slackTeamId }, connection.botToken, result.output)) throw new Error("slack_preview_failed");
      } else {
        await postSlackChannelMessage(connection.botToken, channelId, result.output, AbortSignal.timeout(30_000));
      }
    } else if (slack) await postEventDm({ organizationId: item.organizationId, memberId, userId, title: item.title }, result.output);
    else {
      const { deliverEventScriptReply } = await import("../channels/web");
      await deliverEventScriptReply({
        organizationId: item.organizationId, userId, memberId, runId: id, title: item.title, output: result.output,
      });
    }
  } catch (error) {
    if (item.deliveryChannel === "chat") return settle(id, "failed", deliveryError(error), undefined, { delivery: true });
    return settle(id, "failed", slack ? SLACK_UNAVAILABLE : "Could not deliver the script result.");
  }
  await settle(id, "completed", null, sourceKind === "app" ? undefined : result.output.slice(0, 500));
}

async function startAgent(to: Send, id: string, job: Job, payload: string) {
  const { item, memberId, userId } = job;
  if (item.deliveryChannel === "chat" && job.chat) {
    const { target, auth } = await privateDelivery(id, job);
    const { reminderSender } = await import("../schedules/reminders");
    return reminderSender(to)({ occurrenceId: id, target, auth, title: item.title, text: eventPrompt(item, payload, job.appAccount, job.pageWatch, job.sourceKind === "webhook") });
  }
  const channel = item.deliveryChannel === "chat" ? await eventChannelTarget(item, userId, memberId) : null;
  const dm = item.deliveryChannel === "slack_dm" ? await openEventDm({
    organizationId: item.organizationId, memberId, userId, title: item.title,
  }).catch(() => null) : null;
  const target = channel ?? dm;
  const chat = target ? await startSlackEventTurn(id, job, target.channelId) : job.chat;
  if (!chat) return settle(id, "failed", SLACK_UNAVAILABLE);
  const personal = !channel && item.visibility === "personal";
  // Reuse scheduled session isolation, billing and approval rules. Only webhook agents can use task memory. There is no calendar occurrence.
  const auth = memberAuth(target ? "waka-slack" : "waka-web", {
    orgId: item.organizationId, userId: personal ? userId : null, memberId: personal ? memberId : null,
  }, {
    ...(job.pageWatch && { pageWatch: "true" }), eventRunId: id, scheduledOccurrenceId: id, scheduledSegmentId: job.segmentId, scheduledTurnId: job.turnId,
    scheduledContextMode: "task", scheduledVisibility: channel ? "org" : item.visibility, scheduledRecipientMemberId: memberId,
    scheduledChatId: chat.id, scheduledPlatform: target ? "slack" : "web", threadId: chat.threadId,
    ...(channel ? { slackTeamId: channel.connection.slackTeamId } : dm ? { slackTeamId: dm.slackTeamId, eventHeading: dm.heading } : { webThreadId: chat.threadId, webRecipientUserId: userId, eventTitle: item.title }),
  });
  const options = { title: item.title, auth, turnPolicy: "queue" as const };
  if (target) {
    const { default: slack } = await import("../channels/slack");
    await to(slack, { channelId: target.channelId }).send(eventPrompt(item, payload, job.appAccount, job.pageWatch, job.sourceKind === "webhook"), options);
  } else {
    const { default: web } = await import("../channels/web");
    await to(web, { threadId: chat.threadId }).send(eventPrompt(item, payload, job.appAccount, job.pageWatch, job.sourceKind === "webhook"), options);
  }
}

function parseEvent(body: string): unknown {
  try { return JSON.parse(body); } catch { return null; }
}

export async function dispatchEvents(
  to: Send, runs: readonly { id: string }[], payload: string,
  { runScript: run = runEventScript, slack, webhookAuth }: { runScript?: typeof runEventScript; slack?: SlackGoalMessage; webhookAuth?: "hmac_sha256" | "shared_token" } = {},
) {
  const event = parseEvent(payload);
  await Promise.all(runs.map(async ({ id }) => {
    try {
      const job = await startEventRun(id, syncSubscription, event);
      if (!job) return;
      if (job.pausedGoalId !== undefined) return await postGoalPaused(job.pausedGoalId, "access");
      if ("scheduled" in job && job.scheduled) {
        const { reminderSender } = await import("../schedules/reminders");
        const app = job.sourceKind === "app" ? event as { triggerId?: string; payload?: unknown } : null;
        const { ids, omitted } = goalEventIds(app ? app.payload : event, app?.triggerId === "gmail.on_message_received", job.matched);
        const sent = await dispatchScheduledTurn(reminderSender(to), job.scheduled, job, {
          ids: { sourceId: job.item.sourceId, trigger: app?.triggerId ?? job.sourceKind, ...ids }, omitted, matched: job.matched, webhookAuth,
        }, job.sourceKind === "slack_channel" && slack ? { ...slack, runId: id } : undefined);
        // The handler's work ends on queue admission, even when the conversation is waiting for approval.
        await settle(id, sent ? "completed" : "skipped");
        return;
      }
      try {
        if (job.item.deliveryChannel === "chat" && !job.item.targetChatId) throw new Error("destination_changed");
        if (job.item.handlerType === "script") {
          await runScript(id, job, payload, run);
        } else await startAgent(to, id, job, payload);
      } catch (error) {
        if (job.item.deliveryChannel !== "chat") throw error;
        if (job.chat) await finishScheduledRun(job.segmentId, deliveryError(error));
        await settle(id, "failed", deliveryError(error), undefined, { delivery: true });
      }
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
  const eventId = request.headers.get("x-waka-event-id") || request.headers.get("x-github-delivery") || undefined;
  const rawDigest = eventId ? undefined : createHash("sha256");
  const body = await authenticatedPayload(request, source.webhookAuthMode, openChannelSecret(source.webhookSecretSealed), rawDigest);
  if (body instanceof Response) return body;
  if (source.status !== "active") return new Response(null, { status: 409 });
  const { runs, status } = await enqueueEvent(source.organizationId, params.sourceId, Buffer.byteLength(body), undefined,
    eventId, parseEvent(body), rawDigest?.digest("hex"));
  if (runs.length) waitUntil(dispatchEvents(to, runs, body, { webhookAuth: source.webhookAuthMode }).catch(() => console.warn("Event dispatch unavailable")));
  return new Response(null, { status, headers: status === 429 ? { "Retry-After": "60" } : undefined });
}

export async function receiveSlackMessage(
  to: Send, connection: { organizationId: string; slackTeamId: string; botUserId: string }, event: unknown,
) {
  const { organizationId, slackTeamId, botUserId } = connection;
  const incoming = slackEventMessage(event, botUserId);
  if (!incoming) return;
  const threadTs = record(event)?.thread_ts;
  const message = { ...incoming, threadId: typeof threadTs === "string" ? threadTs : incoming.ts };
  const s = tables.eventSource;
  const store = slackWebhookContext.getStore();
  const reply = message.threadId !== incoming.ts;
  if (store?.retry && !reply) return;
  const eventKey = JSON.stringify([message.channel, message.ts]);
  const matches = db.select({ id: s.id, memberId: s.ownerMemberId, channel: s.slackChannelId, types: s.slackEventTypes }).from(s).where(and(
    eq(s.organizationId, organizationId), eq(s.status, "active"), eq(s.kind, "slack_channel"), eq(s.slackTeamId, slackTeamId),
    or(eq(s.slackChannelId, message.channel), isNull(s.slackChannelId)),
  ));
  if (store?.retry) {
    store.webGoalReceived = matches.then(rows => receivedSlackWebGoal(rows.map(row => row.id), eventKey)).catch(() => false);
    await store.webGoalReceived;
    return;
  }
  const received = Promise.withResolvers<boolean>();
  const checks = new Map<string, ReturnType<typeof checkSlackWatches>>();
  const payload = JSON.stringify(message);
  const admissions = matches.then(sources => sources.map(async ({ id, memberId, channel, types }) => {
    if (!memberId || !types?.includes("message")) return;
    const access = checks.get(memberId) ?? checkSlackWatches(organizationId, memberId, message.channel, slackTeamId);
    checks.set(memberId, access);
    if (!await access.catch(() => null)) return;
    const result = await enqueueEvent(organizationId, id, Buffer.byteLength(payload), undefined, eventKey, message);
    if ("webGoalReceived" in result && result.webGoalReceived) received.resolve(true);
    return { runs: result.runs, channel };
  }));
  // Resolve on the first confirmed admission or once all sources declined, before waiting for dispatch.
  if (store && reply) {
    const done = admissions.then(jobs => Promise.allSettled(jobs)).then(() => false, () => false);
    store.webGoalReceived = Promise.race([received.promise, done]);
  }
  await Promise.all((await admissions).map(async job => {
    const queued = await job;
    if (!queued) return;
    const { runs, channel } = queued;
    await dispatchEvents(to, runs, payload, {
      slack: channel ? { teamId: slackTeamId, channel, ts: message.ts, threadId: message.threadId } : undefined,
    });
  }));
}

/** `raw` comes from a request whose signature Eve has verified. */
export async function receiveTeamsMessage(to: Send, raw: unknown) {
  const event = teamsEventMessage(raw);
  if (!event) return;
  const link = await db.query.teamsConnection.findFirst({ where: { teamsTenantId: event.tenantId } });
  if (!link || (link.botId && link.botId !== event.botId)) return;
  const { organizationId } = link;
  const { message } = event;
  const matches = await db.query.eventSource.findMany({
    where: { organizationId, kind: "teams_channel", status: "active", teamsChannelId: message.channel },
    columns: { id: true, ownerMemberId: true },
  });
  if (!matches.length || !await claimTeamsEvent(organizationId, message.channel, message.id)) return;
  // One live roster answers for the sender and every listener's owner.
  const readers = await teamsChannelReaders(link, message.channel, raw);
  if (!readers?.includesPerson(event.sender)) return;
  const payload = JSON.stringify(message);
  await Promise.all(matches.map(async ({ id, ownerMemberId }) => {
    if (!ownerMemberId || !await readers.includesMember(ownerMemberId)) return;
    const { runs } = await enqueueEvent(organizationId, id, Buffer.byteLength(payload), undefined, undefined, message);
    await dispatchEvents(to, runs, payload);
  }));
}
