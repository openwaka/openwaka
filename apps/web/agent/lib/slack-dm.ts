import { randomUUID } from "node:crypto";

import { db } from "@waka/db";

import { isLocale, type Locale } from "../../lib/locale";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { AUTOMATION_HEADING } from "@waka/protocol/web-chat";
import { automatedTurn, liveInternalSlackChat, slackOriginThread } from "./chat-audience";
import { deliverFinalReply } from "./final-reply";
import { agentActor } from "./product-events";
import { slackAttribution, slackLabel, slackOriginLine, slackSenderDetails } from "./slack-attribution";
import { checkSlackScheduledMember } from "./slack-auth";
import { missingScope, requireScopes, slackPerson } from "./slack-channel-manage";
import { readSlackRoom, slackChannelVisible, SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { postSlackChannelMessage } from "./slack-external-review";
import { scheduledSlackMember, type SlackUser } from "./slack-member";
import { rememberSlackRelay } from "./slack-proactive-cache";
import { requestSlack, slackPermalink } from "./slack-webhook";
import { fetchSlackDirectory, slackContact, type SlackContact } from "./team-directory";
import { memberScope, record, type MemberAuth } from "./tool-support";

const copy = {
  en: { question: (name: string) => `Send a Slack DM to ${name}?`, recipient: "Recipient: ", group: "Send one Slack group DM?", people: "Recipients: " },
  zh: { question: (name: string) => `给 ${name} 发送 Slack 私信吗？`, recipient: "收件人：", group: "发送一条 Slack 多人私信吗？", people: "收件人：" },
  "pt-BR": { question: (name: string) => `Enviar uma mensagem direta para ${name} no Slack?`, recipient: "Destinatário: ", group: "Enviar uma DM em grupo no Slack?", people: "Destinatários: " },
  de: { question: (name: string) => `Nachricht an ${name} über Slack senden?`, recipient: "Empfänger: ", group: "Eine Gruppen-DM in Slack senden?", people: "Empfänger: " },
};

export type SlackDm = {
  connectionId: string;
  senderSlackUserId: string;
  senderName: string;
  recipients: { id: string; name: string; handle?: string }[];
  locale: Locale;
  requested: string | string[];
  body: string;
  /** The channel thread that asked, for a DM to one teammate. Its name and link are there only if they can open the channel. */
  origin?: { channelId: string; threadTs: string; visible: boolean; channelName?: string; permalink?: string | null };
};

type Input = { recipient: string | string[]; text: string; expectsAnswer?: boolean };
type Chat = NonNullable<Awaited<ReturnType<typeof liveInternalSlackChat>>>;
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

function directoryRecipient(directory: Awaited<ReturnType<typeof fetchSlackDirectory>> | null, requested: string) {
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
  const chat = !automatedTurn(auth) && !auth.current?.attributes.eventRunId && await liveInternalSlackChat(auth).catch(() => null);
  if (!chat) throw new Error("Slack DMs require a verified member in an internal Slack chat.");
  const { connection, slackUserId, teamId } = chat;
  if (pinned && (pinned.connectionId !== connection.id || pinned.senderSlackUserId !== slackUserId ||
      !pinned.recipients || JSON.stringify(pinned.requested) !== JSON.stringify(input.recipient) || pinned.body !== input.text)) throw new Error(changed);
  const timeout = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const { botToken } = connection;
  const group = Array.isArray(input.recipient);
  if (group && !await requireScopes(botToken, ["mpim:write"], deadline)) throw new Error("Cannot verify Slack group DM permissions.");
  const ids = new Set<string>();
  const byName = new Map<string, string>();
  if (pinned) {
    for (const person of pinned.recipients) ids.add(person.id);
  } else {
    let directory: Awaited<ReturnType<typeof fetchSlackDirectory>> | null | undefined;
    for (const requested of typeof input.recipient === "string" ? [input.recipient] : input.recipient) {
      const explicit = requested.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>$/)?.[1] ?? requested.match(/^[UW][A-Z0-9]+$/)?.[0];
      if (explicit) ids.add(explicit);
      else {
        directory ??= await fetchSlackDirectory(botToken, teamId, deadline).catch(() => null);
        const id = directoryRecipient(directory, requested);
        ids.add(id);
        byName.set(id, requested);
      }
    }
    if (group) ids.add(slackUserId);
  }
  if (group && (ids.size < 2 || ids.size > 7 || !ids.has(slackUserId))) {
    throw new Error("A Slack group DM needs 2–7 full members including the requester.");
  }
  const recipients = await Promise.all([...ids].map(async id => {
    if (!/^[UW][A-Z0-9]+$/.test(id)) throw new Error(unavailable);
    const info = await requestSlack({ botToken, signal: deadline }, "users.info", { user: id }).catch(() => null);
    const person = info?.ok === true && slackContact(info.user as SlackUser, id, teamId);
    const display = person && name(person);
    if (!person || !display) throw new Error(unavailable);
    const requested = byName.get(id);
    if (requested && !matches(person, requested)) throw new Error(changed);
    return { id, name: display, handle: slackLabel(person.slackHandle) };
  }));
  return { chat, recipients };
}

/** False also when Slack does not say who is in the channel. */
function canOpenOrigin({ connection, audience, channelId }: Chat, slackUserId: string) {
  return slackChannelVisible(connection.botToken, channelId, audience === "public", slackUserId, AbortSignal.timeout(SLACK_VERIFICATION_MS));
}

async function dmOrigin(auth: MemberAuth, chat: Chat, recipients: SlackDm["recipients"]): Promise<SlackDm["origin"]> {
  const thread = slackOriginThread(auth, chat);
  if (!thread || recipients.length !== 1 || recipients[0].id === chat.slackUserId) return;
  if (!chat.channelName || !await canOpenOrigin(chat, recipients[0].id)) return { ...thread, visible: false };
  return {
    ...thread, visible: true, channelName: chat.channelName,
    permalink: await slackPermalink(chat.connection.botToken, thread.channelId, thread.threadTs),
  };
}

export async function prepareSlackDm(auth: MemberAuth, input: Input, pinned?: SlackDm): Promise<SlackDm> {
  const { chat, recipients } = await verifyDm(auth, input, pinned);
  if (pinned) return pinned;
  const sender = await slackSenderDetails(chat.userId, input.text);
  if (!sender) throw new Error("Could not verify your name for the Slack DM.");
  return {
    connectionId: chat.connection.id, senderSlackUserId: chat.slackUserId, ...sender,
    recipients, requested: input.recipient, body: input.text, origin: await dmOrigin(auth, chat, recipients),
  };
}

function deliveredText(dm: SlackDm) {
  if (dm.recipients.length === 1 && dm.senderSlackUserId === dm.recipients[0].id) return dm.body;
  return slackAttribution(dm) + (dm.origin ? "\n" + slackOriginLine(dm.locale, dm.origin) : "") + "\n\n" + dm.body;
}

export function slackDmPrompt(dm: SlackDm) {
  const text = deliveredText(dm);
  const labels = copy[dm.locale];
  const preview = text.length > 500 ? text.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
  const group = dm.recipients.length > 1;
  const recipients = dm.recipients.map(person => withHandle(person.name, person.handle)).join(", ");
  return [group ? labels.group : labels.question(dm.recipients[0].name), (group ? labels.people : labels.recipient) + recipients, preview].join("\n");
}

/** The message as the check reads it: the people it was resolved to, not the names that were typed. */
export function slackDmCall({ recipients, senderSlackUserId, body }: SlackDm) {
  const others = recipients.filter(person => person.id !== senderSlackUserId);
  const group = recipients.length > 1;
  return {
    action: "send_slack_dm", send: true,
    description: group ? "Opens one Slack group chat with these people and the person, and sends this message there in the person's name." : "Sends a private Slack message in the person's name.",
    reaches: !others.length ? "only the person who asked" : others.length === 1 ? "1 colleague" : others.length + " colleagues",
    input: { to: [...others.map(slackPerson), ...(group || !others.length ? ["the person who asked"] : [])], text: body },
  };
}

/** Keep a question asked from a channel thread, so that its answer can go back there. */
async function awaitAnswer(auth: MemberAuth, dm: SlackDm, dmTs: string) {
  const { orgId, memberId } = memberScope(auth) ?? {};
  if (!dm.origin || !orgId || !memberId) return false;
  const { channelId, threadTs } = dm.origin;
  const [recipient] = dm.recipients;
  return rememberSlackRelay(dm.connectionId, recipient.id, randomUUID(), {
    orgId, dmTs, question: dm.body.slice(0, 1_000), locale: dm.locale, recipientName: recipient.name,
    asker: { memberId, slackUserId: dm.senderSlackUserId, name: dm.senderName }, origin: { channelId, threadTs },
  }).catch(() => {
    console.warn("Could not save where to send the answer to a Slack DM");
    return false;
  });
}

export async function sendSlackDm(auth: MemberAuth, input: Input, dm: SlackDm, signal: AbortSignal, key: string) {
  const { chat } = await verifyDm(auth, input, dm, signal);
  const { connection } = chat;
  if (dm.origin?.visible && !await canOpenOrigin(chat, dm.recipients[0].id)) throw new Error(changed);
  signal.throwIfAborted();
  try {
    const { botToken } = connection;
    let channel = dm.recipients[0].id;
    if (dm.recipients.length > 1) {
      const users = dm.recipients.map(person => person.id).join(",");
      const opened = await requestSlack({ botToken, signal }, "conversations.open", { users });
      if (opened.error === "missing_scope") return { ok: false, error: "missing_scope", message: (await missingScope(botToken)).message };
      const id = record(opened.channel)?.id;
      if (!opened.ok || typeof id !== "string" || !/^[CG][A-Z0-9]+$/.test(id)) throw new Error("slack_dm_unavailable");
      channel = id;
    }
    const ts = await deliverFinalReply("slack",
      () => postSlackChannelMessage(botToken, channel, deliveredText(dm), signal),
      undefined, agentActor(auth.current, key), "rate-limit");
    const waiting = !!ts && input.expectsAnswer !== false && await awaitAnswer(auth, dm, ts);
    return { ok: true, status: "sent", recipient: dm.recipients.map(person => person.name).join(", "), ts, ...(waiting && { waiting }) };
  } catch {
    return { ok: false, error: "slack_send_failed", message: "Delivery could not be confirmed. Check the DM before sending again." };
  }
}

/** A name someone chose, on one line and without Markdown, links or mentions. */
export function escapeSlackText(text: string) {
  return text.replace(/\s+/g, " ").replace(/[\\`*_~<>[\]]/g, "\\$&");
}

type EventRecipient = { organizationId: string; memberId: string; userId: string; title: string };

/**
 * The member's own DM with Waka. Null when Waka may not open one (without `im:write`, which it does not ask for) and none
 * is known yet. `openSlackDm` then opens it.
 */
export async function ownSlackDm(
  { botToken, slackUserId, organizationId, memberId }: { botToken: string; slackUserId: string; organizationId: string; memberId: string }, signal: AbortSignal,
) {
  const opened = await requestSlack({ botToken, signal }, "conversations.open", { users: slackUserId });
  const openedId = (opened.channel as { id?: unknown } | undefined)?.id;
  if (opened.ok && typeof openedId === "string" && /^D[A-Z0-9]+$/.test(openedId)) return openedId;
  if (opened.error !== "missing_scope") throw new Error("slack_dm_unavailable");
  const chat = await db.query.chat.findFirst({
    where: { organizationId, platform: "slack", chatType: "p2p", threadRootId: memberId, channelId: { like: "D%" } },
    columns: { channelId: true }, orderBy: { createdAt: "desc" },
  });
  const known = chat?.channelId.split(":")[0];
  const room = known && await readSlackRoom(botToken, known, signal);
  return room && room.audience === "direct" && room.peer === slackUserId ? known : null;
}

/** Open the member's DM with a first message. A post to their user ID does so even without `im:write`. */
export async function openSlackDm(botToken: string, slackUserId: string, text: string) {
  const { ok, channel } = await requestSlack({ botToken }, "chat.postMessage", { channel: slackUserId, markdown_text: text });
  if (!ok || typeof channel !== "string" || !/^D[A-Z0-9]+$/.test(channel)) throw new Error("slack_dm_unavailable");
  return channel;
}

/** The title of an automation, as a line above what it writes to a member. */
export function automationLine(title: string, locale: string | null | undefined) {
  return "**" + AUTOMATION_HEADING[isLocale(locale) ? locale : "en"](escapeSlackText(title)) + "**";
}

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
  return {
    botToken, slackTeamId, slackUserId, heading: automationLine(title, user.locale),
    channelId: await ownSlackDm({ botToken, slackUserId, organizationId, memberId }, signal),
  };
}

/** Send a script handler's output to its creator's own Slack DM. */
export async function postEventDm(recipient: EventRecipient, output: string) {
  const { botToken, channelId, slackUserId, heading } = await eventRecipient(recipient);
  await postSlackChannelMessage(botToken, channelId ?? slackUserId, heading + "\n\n" + output, AbortSignal.timeout(30_000));
}

/** Post Waka's own notice to a member's Slack DM, after the same checks. */
export async function postMemberDm(recipient: Omit<EventRecipient, "title">, notice: string | { text: string; blocks: unknown[] }, invalidBlocksText?: string) {
  const { botToken, channelId, slackUserId } = await eventRecipient({ ...recipient, title: "" });
  const channel = channelId ?? slackUserId;
  if (typeof notice === "string") return void await postSlackChannelMessage(botToken, channel, notice, AbortSignal.timeout(30_000));
  let result = await requestSlack({ botToken }, "chat.postMessage", { channel, ...notice });
  // Only retry if Slack explicitly rejected the card. A timeout may mean it already arrived.
  if (!result.ok && invalidBlocksText && (result.error === "invalid_blocks" || result.error === "invalid_blocks_format")) {
    result = await requestSlack({ botToken }, "chat.postMessage", {
      channel, text: invalidBlocksText, mrkdwn: false, unfurl_links: false, unfurl_media: false,
    });
  }
  if (!result.ok) throw new Error("slack_send_failed");
}

/** The DM an agent handler's session replies in. It stays quiet unless Slack needs a first message to open the DM. */
export async function openEventDm(recipient: EventRecipient) {
  const { botToken, channelId, slackUserId, slackTeamId, heading } = await eventRecipient(recipient);
  return { channelId: channelId ?? await openSlackDm(botToken, slackUserId, heading), slackTeamId, heading };
}
