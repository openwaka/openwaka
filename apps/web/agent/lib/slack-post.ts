import { db } from "@waka/db";

import type { Locale } from "../../lib/locale";
import { shownPartLine } from "@waka/protocol/shown-part";
import { resolveSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { joinedSlackChannels } from "../../lib/slack-joined-channels";
import { chatAudience, isWebSlackCaller, slackReadAccess, teamAudience, webSlackAudience, webSlackMember } from "./chat-audience";
import { isGoalWake } from "./goal-auth";
import { memberLocale } from "./connector-sign-in";
import { slackAttribution, slackSenderDetails } from "./slack-attribution";
import { checkSlackScheduledMember, slackThreadTarget } from "./slack-auth";
import { readSlackRoom, slackChannelHasMember, SLACK_VERIFICATION_MS, verificationDeadline, verifiedSlackAudience } from "./slack-channel-meta";
import { directPostingOffer, postSlackChannelMessage, reviewSlackPost } from "./slack-external-review";
import { linkifySlackMarkdown, localSlackSources } from "./slack-markdown";
import { scheduledSlackMember } from "./slack-member";
import { slackPermalink } from "./slack-webhook";
import { slackChannelMentionLookup, slackMentionLookup } from "./team-directory";
import { deliverFinalReply } from "./final-reply";
import { agentActor } from "./product-events";
import { isExternalSlackSender, memberScope, type MemberAuth } from "./tool-support";

type Room = Awaited<ReturnType<typeof chatAudience>>;

export function canPostToSlack(auth: MemberAuth, room: Room) {
  const current = auth.current;
  const scope = memberScope(auth);
  if (!scope || !room.teamAllowed) return false;
  if (isWebSlackCaller(current)) return !!scope.userId && !!scope.memberId;
  if (current?.authenticator !== "waka-slack" || current.attributes.scheduledOccurrenceId || !room.room) return false;
  return isExternalSlackSender(auth)
    ? room.audience === "external" && room.policy?.allowExternalPrompt && room.policy.newPostsMode === "auto"
    : !!scope.userId && !!scope.memberId;
}

function denied(error: string, message: string) {
  return { ok: false as const, error, message };
}

const missing = denied("not_in_channel", "Check the channel name and invite @Setall with /invite @Setall. For a private or shared channel, you must also belong to it.");
const bothRequired = denied("not_in_channel", "You and Setall must both be in the channel. Check the channel name, join it in Slack and invite @Setall with /invite @Setall.");
const currentOnly = denied("current_channel_only", "External participants can post only in this channel with automatic new posts enabled.");
const readChannelsOnly = denied("channel_required", "Specify a joined Slack channel to read. Other direct messages and group DMs cannot be read.");
const isolated = denied("private_channel_isolation", "Private or shared channels can only be read inside that channel or in a 1:1 DM with Setall so messages and files are not shared with nonmembers.");
const channelsOnly = denied("channel_required", "Choose a Slack channel for the post. Direct messages and group DMs are not supported.");

const SLACK_TS = /^\d+\.\d+$/;

export function parseSlackMessageRef(value?: string): { messageTs?: string; threadTs?: string; channelId?: string } | undefined {
  if (value === undefined) return {};
  if (SLACK_TS.test(value)) return { messageTs: value, threadTs: value };
  if (!/^https:\/\//i.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.port ||
      !/^(?:[a-z0-9-]+\.)*slack\.com$/.test(url.hostname)) return;
  const match = url.pathname.match(/^\/archives\/([CDG][A-Z0-9]+)\/p(\d{10,20})\/?$/);
  if (!match) return;
  const [, channelId, digits] = match;
  // A reply link points to the child in the path and the root in the query.
  const root = url.searchParams.get("thread_ts");
  if (root !== null && !SLACK_TS.test(root)) return;
  const messageTs = digits.slice(0, -6) + "." + digits.slice(-6);
  return { channelId, messageTs, threadTs: root ?? messageTs };
}

function resolveSlackPostTarget(auth: MemberAuth, channel?: string, signal?: AbortSignal) {
  return resolveSlackChannelTarget(auth, "post", channel, signal);
}

export async function resolveSlackChannelTarget(auth: MemberAuth, action: "read" | "post", channel?: string, signal?: AbortSignal) {
  const scope = memberScope(auth);
  const source = await chatAudience(auth);
  if (isWebSlackCaller(auth.current)) {
    const verified = await webSlackMember(auth, source).catch(() => null);
    if (!verified) {
      return denied("not_allowed", action === "read" ? "Reading Slack channels is unavailable in this chat." : "Posting is unavailable in this chat.");
    }
    const requested = channel?.trim();
    if (!requested) return action === "read" ? readChannelsOnly : channelsOnly;
    const audience = await webSlackAudience(auth, verified);
    let resolved: Awaited<ReturnType<typeof slackActor>>;
    try {
      resolved = await slackActor({ organizationId: verified.orgId, userId: verified.userId }, signal);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "slack_not_configured") return denied("not_connected", "Slack is not connected for this team.");
      return denied("not_allowed", "Could not verify your Slack account in the connected workspace. Make sure your verified email matches your Slack account.");
    }
    return resolveJoinedChannel(resolved.connection, resolved.slackUserId, requested, {
      action, source: audience, external: false, requireMembership: true, scheduled: Boolean(auth.current?.attributes.scheduledOccurrenceId) && !isGoalWake(auth.current),
    }, signal);
  }
  const slackUserId = action === "read" ? (await slackReadAccess(auth, source))?.member?.slackUserId
    : canPostToSlack(auth, source) && auth.current?.attributes.slackUserId;
  if (!scope || !source.room || typeof slackUserId !== "string" || !slackUserId) {
    return denied("not_allowed", action === "read" ? "You can only read the current channel here." : "Posting is unavailable in this chat.");
  }
  const [teamId, current] = source.room;
  const connection = await slackConnectionForTeam(teamId, true);
  if (connection?.organizationId !== scope.orgId) return denied("not_connected", "This Slack workspace is no longer connected.");
  return resolveJoinedChannel(connection, slackUserId, channel?.trim() || current, {
    current, action, source: source.audience, external: isExternalSlackSender(auth), scheduled: !!auth.current?.attributes.scheduledOccurrenceId,
  }, signal);
}

/** The member as the connected workspace knows them now. For whoever chooses a destination outside Slack. */
export async function slackActor({ organizationId, userId }: { organizationId: string; userId: string }, signal?: AbortSignal) {
  const member = await db.query.member.findFirst({
    where: { organizationId, userId }, columns: { id: true }, with: { user: { columns: { email: true } } },
  });
  if (!member) throw new Error("slack_member_unavailable");
  const team = await checkSlackScheduledMember(organizationId, userId, member.id);
  const connection = await slackConnectionForTeam(team, true);
  if (connection?.organizationId !== organizationId) throw new Error("slack_not_configured");
  signal ??= AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const linked = await scheduledSlackMember(connection.botToken, team, organizationId, member.user.email, undefined, signal);
  if (linked?.id !== member.id) throw new Error("slack_member_unavailable");
  return { connection, slackUserId: linked.slackUserId, signal, memberId: member.id };
}

/** A verified member can also choose a destination from the console or another internal chat. */
export async function resolveJoinedChannel(
  connection: NonNullable<Awaited<ReturnType<typeof slackConnectionForTeam>>>, slackUserId: string, requested: string,
  { current, action, source, external, scheduled, requireMembership }: {
    current?: string; action: "read" | "post"; source?: Room["audience"]; external?: boolean; scheduled?: boolean; requireMembership?: boolean;
  }, signal?: AbortSignal,
) {
  const { botToken, botUserId, slackTeamId: teamId } = connection;
  const deadline = verificationDeadline(signal);
  const absent = requireMembership ? bothRequired : missing;
  const reference = requested.match(/^<#([CDG][A-Z0-9]+)(?:\|[^>]*)?>$/)?.[1] ?? requested;
  if (/^D[A-Z0-9]+$/.test(reference)) return action === "read" ? readChannelsOnly : channelsOnly;
  let channelId = reference;
  if (!/^[CG][A-Z0-9]+$/.test(reference)) {
    const name = reference.replace(/^#/, "").toLowerCase();
    if (external && current) {
      // Do not search the workspace directory on behalf of an external participant.
      const room = await readSlackRoom(botToken, current, deadline);
      if (room.channelName?.toLowerCase() !== name) return currentOnly;
      channelId = current;
    } else {
      const joined = await joinedSlackChannels(botToken, deadline).catch(() => []);
      const matches = joined.filter(c => c.name.toLowerCase() === name);
      // Same answer as for a channel the requester is not in, so a private channel's name cannot be probed.
      // Shared channels can repeat a name. Never pick one of them or say that they exist.
      if (matches.length !== 1) return absent;
      channelId = matches[0].id;
    }
  }
  if (external && channelId !== current) return currentOnly;
  const room = await readSlackRoom(botToken, channelId, deadline);
  if (room.isGroupDm) return action === "read" ? readChannelsOnly : channelsOnly;
  if (!room.isMember || (scheduled && room.audience === "unknown")) return absent;
  const audience = action === "read" ? room.audience : await verifiedSlackAudience(room.audience, botToken, teamId, channelId, [botUserId, slackUserId], deadline);
  if ((requireMembership || (channelId !== current && audience !== "public")) && !await slackChannelHasMember(botToken, channelId, slackUserId, deadline)) return absent;
  // The requester belongs there, but others in this room may not. Nonmembers already got the same error as for an unknown channel.
  if (action === "read" && channelId !== current && audience !== "public" && source !== "direct") return isolated;
  if (action === "post" && room.archived) return denied("channel_archived", "Choose an active Slack channel.");
  const policy = audience === "external" ? await resolveSlackChannelPolicy(connection.organizationId, teamId, channelId) : undefined;
  if (policy?.enabled && (!policy.workspaceAllowExternal || !connection.allowExternalChannels)) {
    return denied("slack_external_paused", action === "read" ? "External channels are paused." : "Posting to external channels is paused.");
  }
  const automatic = policy?.enabled && policy.workspaceAllowExternal && policy.newPostsMode === "auto";
  if (external && (!automatic || !policy?.allowExternalPrompt)) return currentOnly;
  deadline.throwIfAborted();
  return {
    ok: true as const, channelId, channelName: room.channelName, isPublic: room.isPublic, connection, slackUserId,
    fromTeam: !!source && teamAudience(source),
    internal: (!source || teamAudience(source)) && teamAudience(audience),
    review: audience !== "public" && audience !== "private" && !automatic,
    external: audience === "external",
    externalTeamAllowed: audience === "external" && Boolean(policy?.enabled && policy.workspaceAllowExternal),
    schedulable: audience === "public" || audience === "private" || !!policy?.enabled,
  };
}

export type SlackDestination = { channelId: string; connectionId: string; requested: string; label: string; preview?: boolean; external?: boolean };

export async function scheduleDestination(auth: MemberAuth | { resolve: (channel: string) => ReturnType<typeof resolveJoinedChannel> }, requested: string, pinned?: SlackDestination) {
  const target = "resolve" in auth ? await auth.resolve(pinned?.channelId ?? requested)
    : await resolveSlackPostTarget(auth, pinned?.channelId ?? (requested === "current" ? undefined : requested));
  if (!target.ok) throw new Error(target.message);
  if (!target.schedulable) throw new Error("Choose a verified internal channel or an enabled Slack Connect channel for scheduled posts.");
  if (pinned && (pinned.requested !== requested || pinned.connectionId !== target.connection.id)) {
    throw new Error("The approved Slack destination changed. Request a new approval.");
  }
  return { requested, channelId: target.channelId, connectionId: target.connection.id,
    preview: target.review, ...(target.external && { external: true }), label: target.channelName ? "#" + target.channelName : `<#${target.channelId}>` };
}

type SlackPostInput = { text: string; channel?: string; threadTs?: string };
/** What the requester approves in the thread they asked in. */
export type SlackPostDraft = { input: string; channelId: string; connectionId: string; text: string; prompt: string };

async function resolvePost(auth: MemberAuth, { text, channel, threadTs }: SlackPostInput, signal: AbortSignal | undefined, draft?: SlackPostDraft) {
  const thread = parseSlackMessageRef(threadTs?.trim());
  if (!thread) return denied("invalid_thread_ts", "Specify a valid Slack thread timestamp or Slack message link.");
  const target = await resolveSlackPostTarget(auth, draft?.channelId ?? (channel?.trim() || thread.channelId), signal);
  if (!target.ok) return target;
  const { channelId, channelName, isPublic } = target;
  if (thread.channelId && thread.channelId !== channelId) {
    return isExternalSlackSender(auth) ? currentOnly
      : denied("thread_channel_mismatch", "The Slack link belongs to a different channel than the requested channel.");
  }
  if (!target.internal && localSlackSources(text, channelId) !== text) {
    return denied("cross_channel_link", "Links to other Slack channels cannot be posted where people outside the team may see them. Leave them out. If the member asked for the link, tell them why it cannot be shared.");
  }
  const scope = memberScope(auth);
  const slackThreadId = auth.current?.attributes.slackThreadId;
  const current = typeof slackThreadId === "string" ? slackThreadTarget(slackThreadId) : undefined;
  const resolvedThreadTs = thread.threadTs;
  const remote = channelId !== current?.channelId || (resolvedThreadTs && resolvedThreadTs !== current.threadTs);
  const sender = remote && scope?.userId ? await slackSenderDetails(scope.userId, text) : undefined;
  const footer = sender && slackAttribution(sender);
  if (footer) {
    text = text.trimEnd();
    if (!text.endsWith(footer)) text += "\n\n" + footer;
  }
  // The card and the answer can be read by people who are not in a private channel. Slack hides its name from them.
  const destination = { channelName, channel: channelName && isPublic ? "#" + channelName : `<#${channelId}>`,
    ...(resolvedThreadTs ? { threadTs: resolvedThreadTs } : {}) };
  return { ok: true as const, target, scope, current, text, footer, destination };
}

const inputKey = ({ text, channel, threadTs }: SlackPostInput) => JSON.stringify([text, channel, threadTs]);
const PREVIEW_LENGTH = 1_500;

const card: Record<Locale, {
  post: (channel: string) => string; reply: (channel: string) => string; thread: string;
  external: string; unverified: string; admin: string; member: (admins: string) => string;
}> = {
  en: {
    post: channel => `Post this in ${channel}?`, reply: channel => `Post this as a thread reply in ${channel}?`, thread: "Open the thread",
    external: "People outside your team can read it.", unverified: "Guests or people I couldn't verify may read it.",
    admin: "To post there without asking, tell Setall or change it in Chat apps → Slack.",
    member: admins => `To post there without asking, an admin (${admins}) can change it in Chat apps → Slack.`,
  },
  zh: {
    post: channel => `把这条消息发到 ${channel} 吗？`, reply: channel => `把这条消息回复到 ${channel} 的话题里吗？`, thread: "打开话题",
    external: "团队外的人也能看到。", unverified: "访客或无法确认身份的人可能会看到。",
    admin: "以后想直接发到那里，跟 Setall 说一声，或在「聊天应用 → Slack」里改。",
    member: admins => `以后想直接发到那里，请找管理员（${admins}）在「聊天应用 → Slack」里改。`,
  },
  "pt-BR": {
    post: channel => `Publicar esta mensagem em ${channel}?`, reply: channel => `Publicar esta resposta em uma conversa de ${channel}?`, thread: "Abrir a conversa",
    external: "Pessoas de fora da equipe podem ler.", unverified: "Convidados ou pessoas que não consegui verificar podem ler.",
    admin: "Para publicar lá sem perguntar, fale com a Setall ou altere em Apps de mensagem → Slack.",
    member: admins => `Para publicar lá sem perguntar, um admin (${admins}) pode alterar isso em Apps de mensagem → Slack.`,
  },
  de: {
    post: channel => `Diesen Beitrag in ${channel} veröffentlichen?`, reply: channel => `Diesen Beitrag als Thread-Antwort in ${channel} veröffentlichen?`, thread: "Thread öffnen",
    external: "Personen außerhalb Ihres Teams können ihn lesen.", unverified: "Gäste oder Personen, die ich nicht prüfen konnte, können ihn eventuell lesen.",
    admin: "Um dort ohne Rückfrage zu posten, sagen Sie es Setall oder ändern Sie es unter Chat-Apps → Slack.",
    member: admins => `Damit dort ohne Rückfrage gepostet wird, kann ein Admin (${admins}) es unter Chat-Apps → Slack ändern.`,
  },
};

/**
 * The card for a post that needs a review, shown where the requester asked. Null when no review is needed, when the post
 * is refused, or when outsiders could see the card: then the preview goes to the requester's DM instead.
 */
export async function reviewSlackPostHere(auth: MemberAuth, input: SlackPostInput, signal?: AbortSignal): Promise<SlackPostDraft | null> {
  const post = await resolvePost(auth, input, signal);
  if (!post.ok || !post.target.review || !post.target.fromTeam || !post.scope?.userId || !post.scope.memberId) return null;
  const { target: { channelId, connection }, scope: { orgId, userId, memberId }, text, destination: { channel, threadTs } } = post;
  return { input: inputKey(input), channelId, connectionId: connection.id, text,
    prompt: await slackPostPrompt({ orgId, userId, memberId }, post.target, channel, text, threadTs) };
}

export async function slackPostPrompt(
  { orgId, userId, memberId }: { orgId: string; userId: string; memberId: string },
  { channelId, connection, external }: Extract<Awaited<ReturnType<typeof resolveJoinedChannel>>, { ok: true }>,
  channel: string, text: string, threadTs?: string,
) {
  const locale = await memberLocale(userId);
  const labels = card[locale];
  const [offer, thread] = await Promise.all([
    external ? directPostingOffer({ orgId, userId, memberId, teamId: connection.slackTeamId, channelId }, connection.botToken) : undefined,
    threadTs ? slackPermalink(connection.botToken, channelId, threadTs) : null,
  ]);
  const shortened = text.length > PREVIEW_LENGTH;
  const facts = [external ? labels.external : labels.unverified, offer?.admin ? labels.admin : offer?.admins && labels.member(offer.admins)];
  return [
    (threadTs ? labels.reply : labels.post)(channel), facts.filter(Boolean).join(" "), ...(thread ? [`[${labels.thread}](${thread})`] : []), "",
    shortened ? text.slice(0, PREVIEW_LENGTH).replace(/[\uD800-\uDBFF]$/, "") + "…" : text, ...(shortened ? [shownPartLine(locale)] : []),
  ].join("\n");
}

/** `draft` is what the requester approved on the card in the thread. The channel and both memberships are checked again. */
export async function postToSlackChannel(auth: MemberAuth, input: SlackPostInput, signal: AbortSignal, key: string, draft?: SlackPostDraft) {
  const post = await resolvePost(auth, input, signal, draft);
  if (!post.ok) return post;
  const { target, scope, current, footer, destination } = post;
  const { channelId, connection, slackUserId } = target;
  if (draft && (draft.input !== inputKey(input) || draft.connectionId !== connection.id)) {
    return denied("destination_changed", "The approved post changed. Request a new approval.");
  }
  let text = draft?.text ?? post.text;
  const { slackMessageTs } = auth.current?.attributes ?? {};
  const messageTs = typeof slackMessageTs === "string" ? slackMessageTs : undefined;
  signal.throwIfAborted();
  if (target.review && !draft) {
    if (!scope?.userId || !scope.memberId) return currentOnly;
    const review = await reviewSlackPost({
      orgId: scope.orgId, memberId: scope.memberId, userId: scope.userId, slackUserId,
      channelId, connectionId: connection.id, teamId: connection.slackTeamId,
    }, connection.botToken, text, destination.threadTs, current && { ...current, askedTs: messageTs }).catch(() => undefined);
    if (!review) return denied("slack_preview_failed", "Could not send the DM preview. Nothing was posted to the channel.");
    return { ok: true, status: "pending_review", ...destination,
      message: "Sent a preview to your DM for review before posting to the channel." };
  }
  if (scope?.orgId && text.includes("@")) {
    const mentions = target.internal && !isExternalSlackSender(auth)
      ? await slackMentionLookup(scope.orgId, connection.slackTeamId)
      : target.externalTeamAllowed
        ? await slackChannelMentionLookup(scope.orgId, connection.slackTeamId, channelId)
        : undefined;
    if (mentions) {
      const body = footer ? text.slice(0, -footer.length) : text;
      text = linkifySlackMarkdown(body, { mentions }) + (footer ?? "");
    }
  }
  try {
    const ts = await deliverFinalReply("slack", () => postSlackChannelMessage(connection.botToken, channelId, text, signal, destination.threadTs),
      undefined, agentActor(auth.current, key));
    const url = ts && await slackPermalink(connection.botToken, channelId, ts);
    return { ok: true, status: "posted", ...destination, ts, ...(url && { url }) };
  } catch {
    return denied("slack_send_failed", "Delivery could not be confirmed. Check the channel before posting again.");
  }
}
