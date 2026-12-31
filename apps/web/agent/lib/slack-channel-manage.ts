import { isIanaTimeZone, localNow } from "@waka/db";
import { callSlackApi } from "eve/channels/slack";
import { defineState } from "eve/context";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { SLACK_CHANNEL_COPY } from "@waka/protocol/approval-copy";
import type { Locale } from "../../lib/locale";
import { consoleUrl } from "../../lib/org-link";
import { cachedSlackConnectionForToken } from "../../lib/slack-connection";
import { slackChannelIdByName } from "../../lib/slack-joined-channels";
import { liveInternalSlackChat } from "./chat-audience";
import { agentActor } from "./product-events";
import { adminNames } from "./runtime-capabilities";
import { slackLabel } from "./slack-attribution";
import {
  readSlackRoom, sanitizedSlackError, slackChannelHasMember, slackChannelMembers, SLACK_VERIFICATION_MS, verificationApi,
} from "./slack-channel-meta";
import { rememberSlackOrigin } from "./slack-message-links";
import type { SlackUser } from "./slack-member";
import { fetchSlackDirectory, slackContact, type SlackContact } from "./team-directory";
import { record, type MemberAuth } from "./tool-support";

export type ChannelRequest =
  | { action: "create"; name: string; isPrivate: boolean; people: string[] }
  | { action: "invite" | "remove"; channel: string; people: string[] }
  | { action: "topic"; channel: string; topic: string }
  | { action: "join" | "archive" | "leave"; channel: string };
type Person = { id: string; name: string; handle?: string };
/** What the requester approved. IDs stay fixed even if a channel or person is renamed. */
export type ChannelPlan = {
  connectionId: string;
  requester: Person;
  request: ChannelRequest;
  channelId?: string;
  channelName: string;
  isPrivate: boolean;
  joinFirst: boolean;
  people: Person[];
};

/** The turn whose own channel Waka just left or archived. Nothing more can be posted there, so the channel drops its reply. */
export const closedChatTurn = defineState<string>("waka.slack.closedChatTurn", () => "");

const WRITE_MS = 10_000;
export class MissingScope extends Error {}
const RECONNECT = "Setall's Slack connection does not have this permission yet. A team admin must reconnect Slack in Chat apps on the web once. Other Slack features keep working.";
/** Where an admin reconnects Slack and who the admins are, for the person who asked. */
async function reconnectHelp(botToken: string) {
  const orgId = cachedSlackConnectionForToken(botToken)?.organizationId;
  if (!orgId) return "";
  const admins = await adminNames(orgId).catch(() => "");
  return `${admins && `Admins: ${admins}. `}Give the person this link: ${consoleUrl("/channels", orgId)}`;
}

export async function missingScope(botToken: string) {
  return new MissingScope(`${RECONNECT} ${await reconnectHelp(botToken)}`.trim());
}

const NOT_FOUND = "No such channel is available. Check the name. For a private channel, the requester must belong to it and someone must first add Setall with /invite @Setall.";
const PERSON = "This requires active full members of this Slack workspace. Guests, bots and people from other companies are excluded.";
const ADMIN_ONLY = "Only Slack workspace admins or owners can ask Setall to create channels, so workspace channel-creation rules are respected.";
const CHANGED = "The approved Slack request changed. Request a new approval.";
const NOT_STARTED = "Nothing was changed in Slack. Tell the person why before requesting approval again.";
const REFUSED = "This was approved, but Slack refused it.";
export const UNCONFIRMED = "Slack did not confirm the result. Check Slack before trying again.";
const ERRORS: Record<string, string> = {
  missing_scope: RECONNECT,
  name_taken: "That channel name is already taken, possibly by a private or archived channel. Ask for another name.",
  restricted_action: "This workspace's Slack settings do not let Setall do this. A Slack workspace admin can change them.",
  ratelimited: "Slack is limiting requests. Try again in a minute.",
  user_is_restricted: PERSON,
  not_in_channel: "Slack could not verify channel membership. Check that Setall is in the channel.",
  cant_kick_from_general: "Slack does not allow removing people from the general channel.",
  cant_archive_general: "The general channel cannot be archived.",
  cant_leave_general: "Setall cannot leave the general channel.",
};

const BAD_NAME = "Slack channel names use lowercase letters, numbers, hyphens and underscores, up to 80 characters. Ask for another name.";

/** Slack only accepts lowercase names. Letters of any script are allowed. */
export function channelName(requested: string) {
  const name = requested.trim().replace(/^#/, "").toLowerCase();
  if (!/^[\p{L}\p{M}\p{N}_-]{1,80}$/u.test(name)) throw new Error(BAD_NAME);
  return name;
}

function explain(code: string) {
  if (code.startsWith("invalid_name")) return BAD_NAME;
  return ERRORS[code] ?? `Slack refused the request (${code}).`;
}

const requiredScopes = (request: ChannelRequest, isPrivate: boolean, joinFirst: boolean) => [
  "users:read",
  ...(request.action === "join" ? [] : [isPrivate ? "groups:write" : "channels:manage"]),
  ...(joinFirst ? ["channels:join"] : []),
];

/** Slack lists a token's scopes in a header. Checking first avoids asking for approval of something that must fail. */
export async function requireScopes(botToken: string, needed: string[], signal: AbortSignal, teamId?: string) {
  let granted: string[] | undefined;
  const api = verificationApi(signal)!;
  const response = await callSlackApi({ botToken, operation: "auth.test", body: {}, api: { async fetch(input, init) {
    const response = await api.fetch!(input, init);
    granted = response.headers.get("x-oauth-scopes")?.split(",").map(scope => scope.trim());
    return response;
  } } }).catch(() => undefined);
  if (teamId) rememberSlackOrigin(teamId, response);
  if (granted && needed.some(scope => !granted!.includes(scope))) throw await missingScope(botToken);
  return response?.ok === true;
}

function person(contact: SlackContact): Person | undefined {
  const name = slackLabel(contact.slackDisplayName) || slackLabel(contact.slackRealName) || slackLabel(contact.slackHandle);
  return name ? { id: contact.slackUserId, name, handle: slackLabel(contact.slackHandle) } : undefined;
}

const label = ({ name, handle }: Person) => handle && handle !== name ? `${name} (@${handle})` : name;

/** Someone as the check reads them. The ID is how a Slack message names them. */
export const slackPerson = ({ id, name, handle }: Person) => `${name} (${handle ? `@${handle}, ` : ""}<@${id}>)`;

export function exactSlackMember(users: SlackContact[], value: string) {
  const wanted = value.replace(/^@/, "").toLowerCase();
  const found = users.filter(user =>
    [user.slackDisplayName, user.slackRealName, user.email, user.slackHandle, user.slackUserId].some(field => field?.toLowerCase() === wanted));
  if (!found.length) throw new Error(`No active full member of this workspace matches "${slackLabel(value)}".`);
  if (found.length > 1) {
    const names = found.slice(0, 10).map(user => {
      const match = person(user);
      return match ? label(match) : user.slackUserId;
    });
    throw new Error(`Several people match "${slackLabel(value)}": ${names.join(", ")}. Ask which one.`);
  }
  return found[0].slackUserId;
}

async function resolvePeople(botToken: string, teamId: string, requested: string[], signal: AbortSignal) {
  const ids: string[] = [];
  let directory: Awaited<ReturnType<typeof fetchSlackDirectory>> | null | undefined;
  for (const value of requested) {
    // Without a digit, "WILLIAM" is more likely a name than an ID. The directory resolves both.
    const id = value.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>$/)?.[1] ?? value.match(/^(?=.*\d)[UW][A-Z0-9]{6,}$/)?.[0];
    if (id) {
      ids.push(id);
      continue;
    }
    directory ??= await fetchSlackDirectory(botToken, teamId, signal).catch(() => null);
    if (directory?.status !== "ok") throw new Error("Cannot verify the complete Slack directory. Ask for Slack mentions.");
    ids.push(exactSlackMember(directory.users, value));
  }
  return [...new Set(ids)];
}

/** `isWorkspaceAdmin` stays out of the plan: it is checked again before every write and never shown. */
async function fullMember(botToken: string, teamId: string, id: string, signal: AbortSignal) {
  // The caller's deadline applies. requestSlack would give up on a profile after 700 ms.
  const info = await callSlackApi({ botToken, operation: "users.info", body: { user: id }, api: verificationApi(signal) }).catch(() => null);
  if (info?.error === "missing_scope") throw await missingScope(botToken);
  if (!info?.ok) throw new Error("Slack could not verify everyone right now. Try again shortly.");
  const user = info.user as SlackUser;
  const contact = slackContact(user, id, teamId);
  const result = contact && person(contact);
  if (!result) throw new Error(PERSON);
  return { person: result, user, isWorkspaceAdmin: Boolean(user.is_admin || user.is_owner || user.is_primary_owner) };
}

export async function checkTeammateAvailability(auth: MemberAuth, requested: string, key: string, signal: AbortSignal) {
  const chat = await liveInternalSlackChat(auth);
  if (!chat) throw new Error("Checking availability requires a verified member in an internal Slack chat.");
  const { connection: { botToken }, teamId, slackUserId } = chat;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
  try {
    await requireScopes(botToken, ["users:read"], deadline);
    await fullMember(botToken, teamId, slackUserId, deadline);
    const [id] = await resolvePeople(botToken, teamId, [requested], deadline);
    const { person, user } = await fullMember(botToken, teamId, id, deadline);
    const result = await callSlackApi({ botToken, operation: "users.getPresence", body: { user: id }, api: verificationApi(deadline) }).catch(() => null);
    if (result?.error === "missing_scope") throw await missingScope(botToken);
    if (!result?.ok || (result.presence !== "active" && result.presence !== "away")) throw new Error("Slack could not confirm presence right now.");
    const now = new Date();
    const localTime = isIanaTimeZone(user.tz) ? localNow(now, user.tz) : undefined;
    const profile = user.profile;
    const expired = !!profile?.status_expiration && profile.status_expiration * 1000 <= now.getTime();
    finished(auth, key, { action: "availability" }, undefined, "success");
    return {
      person: label(person), presence: result.presence, localTime, tz: user.tz, tzLabel: user.tz_label,
      inHuddle: profile?.huddle_state === "in_a_huddle",
      ...(!expired && { untrustedStatusText: profile?.status_text, statusEmoji: profile?.status_emoji }),
    };
  } catch (error) {
    const blocked = error instanceof MissingScope;
    finished(auth, key, { action: "availability" }, undefined, blocked ? "blocked" : "failed", blocked ? "missing_scope" : undefined);
    throw error;
  }
}

async function existingChannel(
  chat: NonNullable<Awaited<ReturnType<typeof liveInternalSlackChat>>>, requested: string, pinnedId: string | undefined, signal: AbortSignal,
) {
  const { botToken } = chat.connection;
  const reference = requested.match(/^<#([CG][A-Z0-9]+)(?:\|[^>]*)?>$/)?.[1] ?? requested;
  const id = pinnedId ?? (/^[CG][A-Z0-9]{6,}$/.test(reference) ? reference
    : await slackChannelIdByName(botToken, reference.replace(/^#/, ""), signal).catch(() => { throw new Error("Slack did not return the channel list. Try again shortly."); }));
  if (!id) throw new Error(NOT_FOUND);
  const room = await readSlackRoom(botToken, id, signal);
  // A private channel must look the same to a nonmember as one that does not exist.
  if (room.audience !== "public" && (!room.isMember || !await slackChannelHasMember(botToken, id, chat.slackUserId, signal))) throw new Error(NOT_FOUND);
  if (room.audience !== "public" && room.audience !== "private") throw new Error("Setall can only do this in channels of this workspace, not in shared channels or group DMs.");
  if (room.audience === "private" && chat.audience !== "direct" && chat.channelId !== id) {
    throw new Error("To protect private channels, ask for this inside that channel or in a one-to-one DM with Setall.");
  }
  if (room.archived) throw new Error("That channel is archived.");
  return { id, name: room.channelName ?? id, isPrivate: room.audience === "private", joined: !!room.isMember,
    creator: room.creator, isGeneral: room.isGeneral };
}

export async function prepareChannelPlan(auth: MemberAuth, request: ChannelRequest, key: string, pinned?: ChannelPlan, signal?: AbortSignal) {
  const chat = await liveInternalSlackChat(auth).catch(() => null);
  if (!chat) throw new Error("Managing Slack channels requires a verified member in an internal Slack chat.");
  const { connection: { id: connectionId, botToken }, teamId, slackUserId } = chat;
  if (pinned && (pinned.connectionId !== connectionId || pinned.requester.id !== slackUserId ||
      JSON.stringify(pinned.request) !== JSON.stringify(request))) throw new Error(CHANGED);
  const timeout = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const channel = request.action === "create" ? undefined : await existingChannel(chat, request.channel, pinned?.channelId, deadline);
  if (request.action === "join" && channel?.joined) throw new Error(`Setall is already in <#${channel.id}>.`);
  const isPrivate = channel?.isPrivate ?? (request.action === "create" && request.isPrivate);
  if (pinned && pinned.isPrivate !== isPrivate) throw new Error(CHANGED);
  if (channel && request.action !== "join" && request.action !== "invite") {
    // existingChannel already checked both memberships for private channels.
    if (!isPrivate && !await slackChannelHasMember(botToken, channel.id, slackUserId, deadline)) {
      throw new Error("The requester must be in this Slack channel.");
    }
    if (request.action === "archive" && channel.isGeneral) throw new Error(ERRORS.cant_archive_general);
    if (request.action === "leave" && !channel.joined) throw new Error("Setall is not in this channel.");
  }
  // Slack lets Waka change only channels it is in. Leaving one it is not in was refused above.
  const joinFirst = !!channel && !channel.joined;
  if (pinned && joinFirst && !pinned.joinFirst) throw new Error(CHANGED);
  try {
    await requireScopes(botToken, requiredScopes(request, isPrivate, joinFirst), deadline);
  } catch (error) {
    if (error instanceof MissingScope) finished(auth, key, request, isPrivate, "blocked", "missing_scope");
    throw error;
  }
  const ids = pinned ? pinned.people.map(({ id }) => id)
    : "people" in request ? await resolvePeople(botToken, teamId, request.people, deadline) : [];
  if (request.action === "remove" && ids.includes(chat.connection.botUserId)) {
    throw new Error("To remove Setall, ask Setall to leave the channel instead.");
  }
  // Waka team membership alone does not establish full Slack membership.
  const [requester, ...people] = await Promise.all(
    [slackUserId, ...ids.filter(id => request.action !== "create" || id !== slackUserId)].map(id => fullMember(botToken, teamId, id, deadline)));
  if (request.action === "create" && !requester.isWorkspaceAdmin) throw new Error(ADMIN_ONLY);
  if ((request.action === "archive" || request.action === "remove") && !requester.isWorkspaceAdmin && channel?.creator !== slackUserId) {
    throw new Error("Only Slack workspace admins, owners or the channel creator can remove people or archive this channel.");
  }
  const plan: ChannelPlan = pinned ? { ...pinned, joinFirst } : {
    connectionId, requester: requester.person, request, channelId: channel?.id, isPrivate, joinFirst, people: people.map(({ person }) => person),
    channelName: channel?.name ?? (request.action === "create" ? request.name : ""),
  };
  return { plan, botToken, currentChannelId: chat.channelId };
}

export function channelPlanPrompt({ request, requester, people, channelName, isPrivate, joinFirst }: ChannelPlan, locale: Locale) {
  const copy = SLACK_CHANNEL_COPY[locale];
  const channel = `${copy.channel}#${channelName}`;
  if (request.action === "join") return [copy.join, channel, copy.joinNote].join("\n");
  const joining = joinFirst ? [copy.joinFirst] : [];
  if (request.action === "archive") return [copy.archive, channel, ...joining, copy.archiveNote].join("\n");
  if (request.action === "leave") return [copy.leave, channel, copy.leaveNote].join("\n");
  if (request.action === "topic") {
    // Keep user text on one line so it cannot introduce other approval controls.
    return [copy.topic, channel, ...joining, copy.newTopic + JSON.stringify(request.topic)].join("\n");
  }
  const names = people.map(label);
  if (request.action === "remove") return [copy.remove, channel, copy.people + names.join(", "), ...joining, copy.removeNote].join("\n");
  if (request.action === "create") {
    return [isPrivate ? copy.createPrivate : copy.createPublic, channel,
      copy.people + [`${requester.name} (${copy.you})`, ...names].join(", "), ...(isPrivate ? [] : [copy.publicNote])].join("\n");
  }
  return [copy.invite, channel, copy.people + names.join(", "),
    ...(isPrivate ? [copy.historyNote] : []), ...joining].join("\n");
}

const EFFECT = {
  create: "Creates a Slack channel and adds these people to it.", invite: "Adds these people to a Slack channel. They can read its messages.",
  remove: "Removes these people from a Slack channel.", topic: "Replaces the topic of a Slack channel.",
  join: "Adds Setall to a public Slack channel.", leave: "Takes Setall out of a Slack channel. It stops answering there.",
  archive: "Archives a Slack channel. Nobody can post there until someone restores it.",
};

/** The change as the check reads it. Plans hold only channels and full members of this workspace. */
export function channelPlanCall({ request, people, channelId, channelName, isPrivate, joinFirst }: ChannelPlan, currentChannelId?: string) {
  const here = channelId && channelId === currentChannelId;
  const channel = "#" + channelName + (channelId ? ` (<#${channelId}>)` : "");
  return {
    action: request.action + "_slack_channel", description: EFFECT[request.action] + (joinFirst && request.action !== "join" ? " Setall joins the channel first." : ""),
    reaches: people.length ? `${people.length === 1 ? "1 colleague" : people.length + " colleagues"} in ${here ? "this" : "an"} internal Slack channel` : here ? "this internal Slack channel" : "1 internal Slack channel",
    people: people.length,
    input: { channel: here ? `this channel (#${channelName})` : channel, private: isPrivate, ...(people.length && { people: people.map(slackPerson) }), ...(request.action === "topic" && { topic: request.topic }) },
  };
}

type WriteResult = { ok: true; response: Record<string, unknown> } | { ok: false; code?: string; response?: Record<string, unknown> };
async function write(botToken: string, operation: string, body: Record<string, unknown>, signal: AbortSignal): Promise<WriteResult> {
  try {
    const response = await callSlackApi({
      botToken, operation, body, api: verificationApi(AbortSignal.any([signal, AbortSignal.timeout(WRITE_MS)])),
    });
    return response.ok ? { ok: true, response } : { ok: false, code: sanitizedSlackError(response.error), response };
  } catch {
    return { ok: false };
  }
}

const failed = (code?: string) => code
  ? { ok: false as const, error: code, message: explain(code) }
  : { ok: false as const, error: "unconfirmed", message: UNCONFIRMED };

async function invite(botToken: string, channel: string, people: Person[], signal = new AbortController().signal) {
  const response = await write(botToken, "conversations.invite", { channel, users: people.map(({ id }) => id).join(","), force: true }, signal);
  const errors = Array.isArray(response.response?.errors) ? response.response.errors : [];
  if (response.ok && !errors.length) return { outcome: "success" as const, code: undefined, members: people.map(label) };
  // Slack can add some people and refuse others, so the member list decides what is reported.
  const present = await slackChannelMembers(botToken, channel, AbortSignal.timeout(SLACK_VERIFICATION_MS));
  if (!present) return { outcome: "unconfirmed" as const, code: undefined, members: [], unconfirmed: people.map(label), message: UNCONFIRMED };
  const members = people.filter(({ id }) => present.has(id)).map(label);
  const missing = people.filter(({ id }) => !present.has(id));
  // Slack lists people who were already in the channel as errors too. They are not failures.
  const errorOf = (id: string) => errors.map(record).find(entry => entry?.user === id)?.error;
  const already = people.filter(({ id }) => present.has(id) && (errorOf(id) === "already_in_channel" ||
    (people.length === 1 && !response.ok && response.code === "already_in_channel"))).map(label);
  const known = { members, ...(already.length && { alreadyMembers: already }) };
  if (!missing.length) return { outcome: "success" as const, code: undefined, ...known };
  // The response can be ok or not when only some people were refused.
  const codes = errors.length ? missing.map(({ id }) => {
    const error = errorOf(id);
    return error === undefined ? undefined : sanitizedSlackError(error);
  }) : [response.ok ? undefined : response.code];
  return { outcome: members.length ? "partial" as const : "failed" as const, code: codes.find(Boolean), ...known,
    notAdded: missing.map(label), message: [...(codes.some(Boolean) ? ["This was approved, but Slack did not add everyone."] : []), ...new Set(codes.map(code => failed(code).message))].join(" ") };
}

async function removePeople(botToken: string, channel: string, people: Person[], signal: AbortSignal) {
  const removed: string[] = [], alreadyAbsent: string[] = [], unconfirmed: string[] = [];
  const notRemoved: { person: string; reason: string }[] = [];
  let code: string | undefined;
  let members: Set<string> | null | undefined;
  for (const person of people) {
    signal.throwIfAborted();
    const response = await write(botToken, "conversations.kick", { channel, user: person.id }, signal);
    const name = label(person);
    if (response.ok) removed.push(name);
    else if (response.code === "user_not_in_channel") alreadyAbsent.push(name);
    else if (!response.code) unconfirmed.push(name);
    else {
      // not_in_channel can refer to Waka itself. Do not claim the person left without checking.
      if (response.code === "not_in_channel") {
        if (members === undefined) members = await slackChannelMembers(botToken, channel, AbortSignal.timeout(SLACK_VERIFICATION_MS));
        if (members && !members.has(person.id)) {
          alreadyAbsent.push(name);
          continue;
        }
      }
      code ??= response.code;
      notRemoved.push({ person: name, reason: explain(response.code) });
    }
  }
  const outcome: Outcome = unconfirmed.length ? "unconfirmed" : !notRemoved.length ? "success"
    : removed.length || alreadyAbsent.length ? "partial" : "failed";
  return { outcome, code, result: {
    ok: outcome === "success" || outcome === "partial", status: outcome, channel: `<#${channel}>`,
    removed, alreadyAbsent, notRemoved, unconfirmed, ...(unconfirmed.length && { message: UNCONFIRMED }),
  } };
}

type Outcome = "success" | "partial" | "failed" | "unconfirmed" | "blocked";
function finished(auth: MemberAuth, key: string, request: ChannelRequest | { action: "availability" }, isPrivate: boolean | undefined, outcome: Outcome, code?: string) {
  const count = "people" in request ? request.people.length : request.action === "availability" ? 1 : 0;
  captureProductEvent("waka_slack_channel_action_finished", agentActor(auth.current, key), {
    channel: "slack", action: request.action, visibility: isPrivate === undefined ? undefined : isPrivate ? "private" : "public", outcome,
    reason: !code ? undefined : code === "missing_scope" ? "permission" : code === "restricted_action" ? "workspace_policy"
      : code === "name_taken" || code.startsWith("invalid_name") ? "name" : "other",
    people_band: count === 0 ? "zero" : count === 1 ? "one" : count <= 5 ? "two_to_five" : "more_than_five",
  });
}

export async function runChannelPlan(auth: MemberAuth, request: ChannelRequest, key: string, approved: ChannelPlan, signal: AbortSignal) {
  const { plan, botToken } = await prepareChannelPlan(auth, request, key, approved, signal).catch(error => {
    signal.throwIfAborted();
    throw new Error(`${(error as Error).message} ${NOT_STARTED}`, { cause: error });
  });
  signal.throwIfAborted();
  const { result, outcome, code } = await execute(request, plan, botToken, signal);
  finished(auth, key, request, plan.isPrivate, outcome, code);
  return code === "missing_scope" ? { ...result, help: await reconnectHelp(botToken) } : result;
}

const failure = (code?: string) => ({
  result: code ? { ...failed(code), message: `${REFUSED} ${explain(code)}` } : failed(), outcome: code ? "failed" as const : "unconfirmed" as const, code,
});

async function execute(request: ChannelRequest, plan: ChannelPlan, botToken: string, signal: AbortSignal) {
  if (request.action === "create") {
    const created = await write(botToken, "conversations.create", { name: request.name, is_private: request.isPrivate }, signal);
    if (!created.ok) return failure(created.code);
    const channel = record(created.response.channel);
    if (typeof channel?.id !== "string") return failure();
    // A stopped turn must not leave the requester outside the channel they just approved.
    const { outcome, code, ...added } = await invite(botToken, channel.id, [plan.requester, ...plan.people]);
    return { outcome: outcome === "failed" ? "partial" as const : outcome, code, result: {
      ok: true as const, status: "created", channel: `<#${channel.id}>`,
      name: typeof channel.name === "string" ? channel.name : request.name, isPrivate: request.isPrivate, ...added,
    } };
  }
  const channel = `<#${plan.channelId}>`;
  if (plan.joinFirst) {
    const joined = await write(botToken, "conversations.join", { channel: plan.channelId }, signal);
    if (!joined.ok) return failure(joined.code);
  }
  if (request.action === "join") return { outcome: "success" as const, code: undefined, result: { ok: true as const, status: "joined", channel } };
  const joined = plan.joinFirst && { wakaJoined: true };
  if (request.action === "remove") {
    const removed = await removePeople(botToken, plan.channelId!, plan.people, signal);
    return { ...removed, result: { ...removed.result, ...joined } };
  }
  if (request.action !== "invite") {
    const response = request.action === "topic"
      ? await write(botToken, "conversations.setTopic", { channel: plan.channelId, topic: request.topic }, signal)
      : await write(botToken, request.action === "archive" ? "conversations.archive" : "conversations.leave", { channel: plan.channelId }, signal);
    if (!response.ok) {
      const error = failure(response.code);
      return { ...error, result: { ...error.result, channel, ...joined } };
    }
    const status = request.action === "topic" ? "topic_updated" : request.action === "archive" ? "archived" : "left";
    return { outcome: "success" as const, code: undefined, result: { ok: true as const, status, channel, ...joined } };
  }
  const { outcome, code, ...added } = await invite(botToken, plan.channelId!, plan.people, signal);
  return { outcome, code, result: { ok: outcome === "success" || outcome === "partial", status: outcome, channel,
    ...joined, ...added } };
}
