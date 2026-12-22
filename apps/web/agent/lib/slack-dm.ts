import { db } from "@waka/db";

import { isLocale, type Locale } from "../../lib/locale";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { EVENT_HEADING } from "../../lib/web-chat";
import { liveInternalSlackChat } from "./chat-audience";
import { deliverFinalReply } from "./final-reply";
import { agentActor } from "./product-events";
import { slackAttribution, slackLabel, slackSenderDetails } from "./slack-attribution";
import { checkSlackScheduledMember } from "./slack-auth";
import { readSlackRoom, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { postSlackChannelMessage } from "./slack-external-review";
import { scheduledSlackMember, type SlackUser } from "./slack-member";
import { requestSlack } from "./slack-webhook";
import { fetchSlackDirectory, slackContact, type SlackContact } from "./team-directory";
import type { MemberAuth } from "./tool-support";

const copy = {
  en: { question: (name: string) => `Send a Slack DM to ${name}?`, recipient: "Recipient: " },
  zh: { question: (name: string) => `给 ${name} 发送 Slack 私信吗？`, recipient: "收件人：" },
  "pt-BR": { question: (name: string) => `Enviar uma mensagem direta para ${name} no Slack?`, recipient: "Destinatário: " },
  de: { question: (name: string) => `Nachricht an ${name} über Slack senden?`, recipient: "Empfänger: " },
};

export type SlackDm = {
  connectionId: string;
  senderSlackUserId: string;
  senderName: string;
  recipientSlackUserId: string;
  recipientName: string;
  handle?: string;
  locale: Locale;
  requested: string;
  body: string;
};

type Input = { recipient: string; text: string };
const unavailable = "Choose an active full member of this Slack workspace by name, handle, email or mention.";
const changed = "The approved Slack DM changed. Request a new approval.";

function name(person: SlackContact) {
  return slackLabel(person.slackDisplayName) || slackLabel(person.slackRealName) || slackLabel(person.slackHandle);
}

function withHandle(display: string, handle?: string) {
  return handle ? `${display} (@${handle})` : display;
}

function matches(person: SlackContact, requested: string) {
  return [person.slackDisplayName, person.slackRealName, person.email, person.slackHandle,
    person.slackHandle && "@" + person.slackHandle].some(field => field?.toLowerCase() === requested.toLowerCase());
}

async function directoryRecipient(botToken: string, team: string, requested: string, signal: AbortSignal) {
  const directory = await fetchSlackDirectory(botToken, team, signal).catch(() => null);
  if (directory?.status !== "ok") throw new Error("Cannot verify the complete Slack directory. Ask for a Slack mention.");
  const found = directory.users.filter(person => matches(person, requested));
  if (!found.length) throw new Error(unavailable);
  if (found.length > 1) {
    const names = found.slice(0, 10).map(person => withHandle(name(person) ?? "Teammate", slackLabel(person.slackHandle)));
    throw new Error(`Several teammates match: ${names.join(", ")}. Ask which person to message.`);
  }
  return found[0].slackUserId;
}

async function verifyDm(auth: MemberAuth, input: Input, pinned?: SlackDm, signal?: AbortSignal) {
  const chat = await liveInternalSlackChat(auth).catch(() => null);
  if (!chat) throw new Error("Slack DMs require a verified member in an internal Slack chat.");
  const { connection, slackUserId, teamId } = chat;
  if (pinned && (pinned.connectionId !== connection.id || pinned.senderSlackUserId !== slackUserId ||
      pinned.requested !== input.recipient || pinned.body !== input.text)) throw new Error(changed);
  const timeout = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const mention = input.recipient.match(/^<@(U[A-Z0-9]+)(?:\|[^>]*)?>$/);
  const explicit = pinned?.recipientSlackUserId ?? mention?.[1] ?? (/^U[A-Z0-9]+$/.test(input.recipient) ? input.recipient : undefined);
  const id = explicit ?? await directoryRecipient(connection.botToken, teamId, input.recipient, deadline);
  if (!/^U[A-Z0-9]+$/.test(id)) throw new Error(unavailable);
  const info = await requestSlack({ botToken: connection.botToken, signal: deadline }, "users.info", { user: id }).catch(() => null);
  const person = info?.ok === true && slackContact(info.user as SlackUser, id, teamId);
  const recipientName = person && name(person);
  if (!person || !recipientName) throw new Error(unavailable);
  if (!explicit && !matches(person, input.recipient)) throw new Error(changed);
  return { chat, person, recipientName };
}

export async function prepareSlackDm(auth: MemberAuth, input: Input, pinned?: SlackDm): Promise<SlackDm> {
  const { chat, person, recipientName } = await verifyDm(auth, input, pinned);
  if (pinned) return pinned;
  const sender = await slackSenderDetails(chat.userId, input.text);
  if (!sender) throw new Error("Could not verify your name for the Slack DM.");
  return {
    connectionId: chat.connection.id, senderSlackUserId: chat.slackUserId, ...sender,
    recipientSlackUserId: person.slackUserId, recipientName, handle: slackLabel(person.slackHandle),
    requested: input.recipient, body: input.text,
  };
}

function deliveredText(dm: SlackDm) {
  return dm.senderSlackUserId === dm.recipientSlackUserId ? dm.body : slackAttribution(dm) + "\n\n" + dm.body;
}

export function slackDmPrompt(dm: SlackDm) {
  const text = deliveredText(dm);
  const labels = copy[dm.locale];
  const preview = text.length > 500 ? text.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
  return [labels.question(dm.recipientName), labels.recipient + withHandle(dm.recipientName, dm.handle), preview].join("\n");
}

export async function sendSlackDm(auth: MemberAuth, input: Input, dm: SlackDm, signal: AbortSignal, key: string) {
  const { chat: { connection } } = await verifyDm(auth, input, dm, signal);
  signal.throwIfAborted();
  try {
    const ts = await deliverFinalReply("slack",
      () => postSlackChannelMessage(connection.botToken, dm.recipientSlackUserId, deliveredText(dm), signal),
      undefined, agentActor(auth.current, key));
    return { ok: true, status: "sent", recipient: dm.recipientName, ts };
  } catch {
    return { ok: false, error: "slack_send_failed", message: "Delivery could not be confirmed. Check the DM before sending again." };
  }
}

type EventRecipient = { organizationId: string; memberId: string; userId: string; title: string };

/**
 * Find an event handler's creator in the team's Slack again for every run: the installation, their membership and their
 * verified email. Guests, bots and deleted accounts never match. `channelId` is null when no DM is known yet.
 */
async function eventRecipient({ organizationId, memberId, userId, title }: EventRecipient) {
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const slackTeamId = await checkSlackScheduledMember(organizationId, userId, memberId);
  const [connection, user] = await Promise.all([
    slackConnectionForTeam(slackTeamId, true), db.query.user.findFirst({ where: { id: userId }, columns: { email: true, locale: true } }),
  ]);
  if (connection?.organizationId !== organizationId || !user) throw new Error("slack_not_configured");
  const { botToken } = connection;
  const person = await scheduledSlackMember(botToken, slackTeamId, organizationId, user.email, undefined, signal);
  if (person?.id !== memberId) throw new Error("slack_member_unavailable");
  const { slackUserId } = person;
  const name = title.replace(/\s+/g, " ").replace(/[\\`*_~<>[\]]/g, "\\$&");
  const recipient = { botToken, slackTeamId, slackUserId, heading: "**" + EVENT_HEADING[isLocale(user.locale) ? user.locale : "en"](name) + "**" };
  const opened = await requestSlack({ botToken, signal }, "conversations.open", { users: slackUserId });
  const openedId = (opened.channel as { id?: unknown } | undefined)?.id;
  if (opened.ok && typeof openedId === "string" && /^D[A-Z0-9]+$/.test(openedId)) return { ...recipient, channelId: openedId };
  if (opened.error !== "missing_scope") throw new Error("slack_dm_unavailable");
  // Without im:write, use a DM this member already has with Waka. Otherwise the first post to their user ID opens it.
  const chat = await db.query.chat.findFirst({
    where: { organizationId, platform: "slack", chatType: "p2p", threadRootId: memberId, channelId: { like: "D%" } },
    columns: { channelId: true }, orderBy: { createdAt: "desc" },
  });
  const known = chat?.channelId.split(":")[0];
  const room = known && await readSlackRoom(botToken, known, signal);
  return { ...recipient, channelId: room && room.audience === "direct" && room.peer === slackUserId ? known : null };
}

/** Send a script handler's output to its creator's own Slack DM. */
export async function postEventDm(recipient: EventRecipient, output: string) {
  const { botToken, channelId, slackUserId, heading } = await eventRecipient(recipient);
  await postSlackChannelMessage(botToken, channelId ?? slackUserId, heading + "\n\n" + output, AbortSignal.timeout(30_000));
}

/** The DM an agent handler's session replies in. It stays quiet unless Slack needs a first message to open the DM. */
export async function openEventDm(recipient: EventRecipient) {
  const { botToken, channelId, slackUserId, slackTeamId, heading } = await eventRecipient(recipient);
  if (channelId) return { channelId, slackTeamId, heading };
  const { ok, channel } = await requestSlack({ botToken }, "chat.postMessage", { channel: slackUserId, markdown_text: heading });
  if (!ok || typeof channel !== "string" || !/^D[A-Z0-9]+$/.test(channel)) throw new Error("slack_dm_unavailable");
  return { channelId: channel, slackTeamId, heading };
}
