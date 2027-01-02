import { jobOfThread, parseWebThreadId } from "@waka/db";
import type { SessionAuthContext } from "eve/context";
import { calls, deliveries, position, queue, tasks, type DeliveryObservation, type SessionView } from "eve/events";
import type { HookContext } from "eve/hooks";
import { createHash } from "node:crypto";

import type { ActivityChannel } from "../../lib/activity";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { approvalTitle } from "@waka/protocol/approval-details";
import { readJob, threadExists } from "../../lib/jobs";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import {
  cancelStoppedRequest, forgetStoppedTurn, saveStoppedRequest, stoppedRequestKey, supersedeStoppedRequests, type RequestText, type StoppedRequest, type StoppedRequestState,
} from "../../lib/stopped-requests";
import { automatedTurn, chatAudience } from "./chat-audience";
import { CONTINUED_RUN } from "./continued-run";
import { browserStopped, repliedInFull } from "./credit-notice";
import { messageText, slackMessageTs } from "./message-text";
import { typedCommand } from "./skill-command";
import { slackThreadTarget } from "./slack-auth";
import { readSlackRoom, slackChannelMembers, SLACK_VERIFICATION_MS, slackUnanswered } from "./slack-channel-meta";
import { deletedSlackMessages, slackThreadActivity } from "./slack-thread-cache";
import { teamsChecked } from "./teams-channel-members";
import { verifyRoom } from "./teams-directory";
import { conversationLink } from "./teams-private-chat";
import { memberScope } from "./tool-support";
import { verifiedChat } from "./verified-chat";
import { slackCardPlace } from "./waiting-approvals";
import { webChatPage, webGoalRoom } from "./web-conversation";

/** The auth attribute of a turn that Waka starts by itself: the key of its stopped request, or CLOSING for a last word about one. */
export const CONTINUED_REQUEST = "continuedRequest";
export const CLOSING = "closing";
const SAVE_MS = 5_000;
const TEXT_CHARS = 2_000;

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Without what a chat app would act on or show as code: mentions, broadcasts, links with a label and hidden markers. */
const readable = (text: string) => text.replace(/<!--|-->/g, " ").replace(/<at\b[^>]*>[^<]*<\/at>/gi, " ")
  .replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1").replace(/<(?:https?|mailto):[^>|\s]*\|([^>]*)>/g, "$1").replace(/<(https?:[^>|\s]*)>/g, "$1")
  .replace(/<[@!#][^>]*>/g, " ").trim();

/** Waka posts the title, so no character stays that could still mention someone or format the line. */
const harmless = (title: string) => title.replace(/[@<>`*~|\\[\]]/g, "").trim();
/** What the WhatsApp adapter writes for a file that came without words. */
const NO_WORDS = /^\[(?:Audio message|Voice message|Image|Video|Sticker|Document: .*)\]$/;

/** What this person asked for in a turn. Nothing that Waka, a schedule or a colleague brought in. */
function requestsOf(view: SessionView, turnId: string, userId: string): RequestText[] {
  return deliveries(view, { turnId }).filter((item) => wrote(item, userId) && !isStop(item)).map(({ parts }) => {
    const text = messageText(parts), typed = readable(typedCommand(text)), slackTs = slackMessageTs(parts);
    const files = parts!.some((part) => part.kind !== "text");
    return {
      turnId, title: files && NO_WORDS.test(text) ? "" : harmless(approvalTitle(typed)), text: Array.from(text).slice(0, TEXT_CHARS).join(""),
      ...(!files && { digest: digest(typed.replace(/\s+/g, " ").toLowerCase()) }), ...(slackTs && { slackTs }),
    };
  });
}

function wrote({ principal, reply, source, parts }: DeliveryObservation, userId: string) {
  return principal?.id === userId && !reply && !!parts?.length && !!source && "channel" in source && !source.hook && !source.scheduleId;
}

const isStop = ({ parts }: DeliveryObservation) => parts?.length === 1 && messageText(parts).toLowerCase() === "!stop";

/** One person's own turn in a chat, also when Waka continues it. Not a scheduled run, a goal's check, an event or the introduction. */
function personOf({ session }: Pick<HookContext, "session">) {
  const { current } = session.auth;
  const scope = memberScope(session.auth);
  if (!current || !scope?.userId || !scope.memberId || session.parent || automatedTurn(session.auth) || current.attributes.eventRunId) return null;
  return { orgId: scope.orgId, userId: scope.userId, memberId: scope.memberId, auth: current };
}

/** Whoever can read a conversation now, as one value to compare. `unanswered`: the chat app did not say, so it proves nothing. */
export type Readers = { audience: string } | { audience?: undefined; unanswered: boolean };
const refused = { unanswered: false }, unanswered = { unanswered: true };

/** Checks that the person is still in the team and in this room, that nobody from outside is, and who else can read it. */
export async function readersOf(auth: SessionAuthContext): Promise<Readers> {
  const attrs = auth.attributes;
  if (auth.authenticator === "waka-teams") {
    const { orgId, userId } = attrs;
    if (typeof orgId !== "string" || typeof userId !== "string") return refused;
    const checked = await teamsChecked(async () => {
      const room = await verifyRoom(orgId, userId, attrs);
      if (!room) return;
      const direct = room.destination.scope === "personal";
      if (!await verifiedChat({ current: auth }, async () => ({ audience: direct ? "direct" : "group", teamAllowed: true }))) return;
      return direct ? "direct" : room.destination.scope + ":" + digest(room.roster.map(({ id }) => id).sort());
    });
    return checked.value ? { audience: checked.value } : checked.unanswered ? unanswered : refused;
  }
  const room = await chatAudience({ current: auth });
  if (!await verifiedChat({ current: auth }, async () => room) || room.canvas) return room.unanswered ? unanswered : refused;
  if (auth.authenticator === "waka-web") {
    const threadId = String(attrs.webThreadId);
    if (!await threadExists(threadId)) return refused;
    if (!parseWebThreadId(threadId)?.conversation) return { audience: "direct" };
    const goal = await webGoalRoom({ orgId: String(attrs.orgId), userId: String(attrs.userId), memberId: String(attrs.memberId) }, threadId);
    // The turn keeps the readers it was admitted with, so a changed list is a refusal to both.
    return goal?.share?.id === attrs.webShare && goal?.audience === attrs.webAudience ? { audience: goal?.audience ?? "direct" } : { audience: "changed" };
  }
  if (auth.authenticator !== "waka-slack") return { audience: "direct" };
  const { channelId, threadTs } = slackThreadTarget(String(attrs.slackThreadId));
  const connection = await slackConnectionForTeam(String(attrs.slackTeamId), true);
  if (!connection) return refused;
  if (threadTs && await slackThreadActivity(connection, channelId, threadTs) === "muted") return refused;
  if (room.audience === "direct") return { audience: "direct" };
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const [place, members] = await Promise.all([
    readSlackRoom(connection.botToken, channelId, signal), room.audience === "public" ? null : slackChannelMembers(connection.botToken, channelId, signal),
  ]);
  if (place.audience === "unknown") return slackUnanswered(signal) ? unanswered : refused;
  if (place.archived) return refused;
  if (room.audience === "public") return place.isMember ? { audience: "public" } : refused;
  return members ? { audience: (room.isGroupDm ? "group" : room.audience) + ":" + digest([...members].sort()) } : unanswered;
}

/** The Slack messages of a request that their author deleted. The other chat apps leave no record of that here. */
export async function deletedMessages({ auth: { authenticator, attributes } }: StoppedRequest): Promise<string[]> {
  if (authenticator !== "waka-slack") return [];
  const { channelId, threadTs } = slackThreadTarget(String(attributes.slackThreadId));
  const connection = threadTs && await slackConnectionForTeam(String(attributes.slackTeamId), true);
  return connection ? deletedSlackMessages(connection.id, channelId, threadTs) : [];
}

/** Where the Billing page finds the conversation. Null when the chat app gives no link to it. */
async function conversationUrl(auth: SessionAuthContext) {
  const attrs = auth.attributes;
  if (auth.authenticator === "waka-web") return webChatPage(String(attrs.webThreadId));
  if (auth.authenticator === "waka-teams") return (await conversationLink(attrs, "en"))?.url ?? null;
  if (auth.authenticator !== "waka-slack") return null;
  const { channelId, threadTs } = slackThreadTarget(String(attrs.slackThreadId));
  const ts = attrs.slackMessageTs ?? attrs.slackSearchTs ?? threadTs;
  return typeof ts === "string" ? (await slackCardPlace(String(attrs.slackTeamId), channelId, { channelId, ts })).url : null;
}

/** The person never saw the message that the app wrote to start a job, so the job's title stands for it. */
async function named(requests: RequestText[], { webThreadId, webMessageId }: SessionAuthContext["attributes"]) {
  const job = jobOfThread(webThreadId), record = job && await readJob(job.memberId, job.jobId);
  return record?.quiet?.includes(String(webMessageId)) ? requests.map((request) => ({ ...request, title: harmless(record.title) })) : requests;
}

/** A reply in a followed Slack or Teams thread that does not mention Waka, so it may be meant for someone else. */
const isFollowUp = (attrs: SessionAuthContext["attributes"]) => attrs.slackFollow !== undefined || attrs.teamsFollow !== undefined;

/** A choice the person made for one message only. Whatever Waka continues later has to ask again. */
const ONE_TIME = /^(?:batch.+|budget(?:Interaction|Session|Micros)|always(?:Approve|Session)|goalCap|webAnswers|webGoalRequest|webGoalAnswer)$/;

/**
 * Whether Waka can safely pick the turn up later: a member's own message to Waka that stopped with every step's result known.
 * A step that was cancelled looks the same whether it had started or not. A continuation is never continued again, not even
 * when a message joined it: that message then carries the turn's identity, but the older request would be lost.
 */
function continuable({ session, view }: Pick<HookContext, "session" | "view">, turnId: string) {
  const person = personOf({ session });
  const attrs = person?.auth.attributes;
  if (!person || !attrs || isFollowUp(attrs) || [CONTINUED_RUN, "continuesRun", CONTINUED_REQUEST].some((name) => attrs[name] !== undefined)) return null;
  if (calls(view, { turnId }).some(({ state }) => state === "running" || state === "blocked" || state === "cancelled") ||
      tasks(view, { status: "working" }).length || browserStopped(view, turnId) ||
      deliveries(view, { turnId }).some(({ source }) => source && "channel" in source && source.hook)) return null;
  const requests = requestsOf(view, turnId, person.userId);
  return requests.length ? { ...person, requests } : null;
}

/**
 * Saves a request that credits stopped, so that Waka can finish it after a top-up. Runs before the turn is cancelled, and
 * must never hold that up: without a saved request the person reads the old notice and asks again.
 */
export async function rememberStoppedRequest({ session, view }: Pick<HookContext, "session" | "view">, turnId: string) {
  const deadline = Date.now() + SAVE_MS;
  const signal = AbortSignal.timeout(SAVE_MS);
  const save = async () => {
    const stop = continuable({ session, view }, turnId);
    if (!stop) return;
    const { orgId, userId } = stop;
    const auth = { ...stop.auth, attributes: Object.fromEntries(Object.entries(stop.auth.attributes).filter(([name]) => !ONE_TIME.test(name))) };
    const [readers, url, requests] = await Promise.all([readersOf(auth), conversationUrl(auth).catch(() => null), named(stop.requests, auth.attributes)]);
    if (readers.audience === undefined || readers.audience === "changed" || signal.aborted) return;
    await saveStoppedRequest({
      orgId, userId, sessionId: session.id, turnId, auth, audience: readers.audience, url, requests,
      // Working tasks already prevent a save. An idle task can still wake up after the stop.
      startIndex: queue(view).length || tasks(view, { status: "idle" }).length ? undefined : position(view),
      channel: auth.authenticator.replace(/^waka-/, "") as ActivityChannel,
      ...(auth.authenticator === "waka-slack" && { thread: String(auth.attributes.slackThreadId) }),
    }, signal, Math.max(1, deadline - Date.now()));
  };
  const late = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const saving = save();
  saving.catch(() => undefined);
  late.catch(() => undefined);
  await Promise.race([saving, late]).catch(() => console.warn("A request that credits stopped could not be saved"));
}

const WAITS = [["up_to_10m", 10], ["up_to_1h", 60], ["up_to_6h", 360]] as const;

/** One saved request, once: either Waka started to work on it again, or it never will. */
export function requestContinued(stop: StoppedRequestState, outcome: "started" | "dropped", reason?: "expired" | "new_message" | "cancelled" | "access" | "audience_changed" | "session_ended" | "not_started") {
  const minutes = (Date.now() - Date.parse(stop.at)) / 60_000;
  captureProductEvent("waka_credit_request_continued", { orgId: stop.orgId, userId: stop.userId, source: "agent", key: stop.key + ":" + stop.at }, {
    channel: stop.channel, outcome, reason, wait_band: WAITS.find(([, up]) => minutes <= up)?.[0] ?? "over_6h",
  });
}

/** Slack and Teams read `!stop` before it reaches a turn. In the other chats it is a message like any other, unless something waits for credits. */
const TYPED_STOP = ["waka-web", "waka-telegram", "waka-whatsapp", "waka-imessage"];

/** True when this message is the person's `!stop` for what waited, or is being continued, in this conversation. The turn then has nothing to do. */
export async function calledOff(ctx: Pick<HookContext, "session">, message: DeliveryObservation | undefined, turnId: string) {
  const person = personOf(ctx);
  if (!person || !message || !TYPED_STOP.includes(person.auth.authenticator) || !wrote(message, person.userId) || !isStop(message)) return false;
  const stop = await cancelStoppedRequest(stoppedRequestKey(ctx.session.id, person.userId), turnId);
  if (stop) requestContinued(stop, "dropped", "cancelled");
  return !!stop;
}

/**
 * The person wrote something new and Waka works on it, so what waited here no longer starts by itself. Called when a turn
 * starts, and again once it has `answered`: a message that did not mention Waka counts only then.
 */
export async function supersedeStopped(ctx: Pick<HookContext, "session" | "view">, turnId: string, answered = false) {
  const person = personOf(ctx);
  if (!person || person.auth.attributes[CONTINUED_REQUEST] !== undefined || isFollowUp(person.auth.attributes) !== answered) return;
  const stop = await supersedeStoppedRequests(person, ctx.session.id, requestsOf(ctx.view, turnId, person.userId));
  // Work that this message joined was already counted as started.
  if (stop && stop.state !== "cancelled" && !stop.runTurnId) requestContinued(stop, "dropped", "new_message");
}

/** The last model call can spend the final credits on a complete answer. Then nothing is left to continue. */
export async function forgetAnswered(ctx: Pick<HookContext, "session" | "view">, turnId: string) {
  const person = personOf(ctx);
  if (person && repliedInFull(ctx.view, turnId)) await forgetStoppedTurn(person, ctx.session.id, turnId);
}
