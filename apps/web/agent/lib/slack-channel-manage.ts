import { callSlackApi } from "eve/channels/slack";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { SLACK_CHANNEL_COPY } from "../../lib/approval-copy";
import type { Locale } from "../../lib/locale";
import { slackChannelIdByName } from "../../lib/slack-joined-channels";
import { liveInternalSlackChat } from "./chat-audience";
import { agentActor } from "./product-events";
import { slackLabel } from "./slack-attribution";
import {
  readSlackRoom, sanitizedSlackError, slackChannelHasMember, slackChannelMembers, SLACK_VERIFICATION_MS, verificationApi,
} from "./slack-channel-meta";
import type { SlackUser } from "./slack-member";
import { fetchSlackDirectory, slackContact, type SlackContact } from "./team-directory";
import { record, type MemberAuth } from "./tool-support";

export type ChannelRequest =
  | { action: "create"; name: string; isPrivate: boolean; people: string[] }
  | { action: "invite"; channel: string; people: string[] }
  | { action: "join"; channel: string };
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

const WRITE_MS = 10_000;
class MissingScope extends Error {}
export const RECONNECT = "Waka's Slack connection does not have this permission yet. A team admin must reconnect Slack in Chat apps on the web once. Other Slack features keep working.";
const NOT_FOUND = "No such channel is available. Check the name. For a private channel, the requester must belong to it and someone must first add Waka with /invite @Waka.";
const PERSON = "Only active full members of this Slack workspace can be invited, not guests, bots or people from other companies.";
const ADMIN_ONLY = "Only Slack workspace admins or owners can ask Waka to create channels, so workspace channel-creation rules are respected.";
const CHANGED = "The approved Slack request changed. Request a new approval.";
const NOT_STARTED = "Nothing was changed in Slack. Tell the person why before requesting approval again.";
const REFUSED = "The requester approved this on the card, but Slack refused it.";
export const UNCONFIRMED = "Slack did not confirm the result. Check Slack before trying again.";
const ERRORS: Record<string, string> = {
  missing_scope: RECONNECT,
  name_taken: "That channel name is already taken, possibly by a private or archived channel. Ask for another name.",
  restricted_action: "This workspace's Slack settings do not let Waka do this. A Slack workspace admin can change them.",
  ratelimited: "Slack is limiting requests. Try again in a minute.",
  user_is_restricted: PERSON,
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
  ...(request.action === "join" ? [] : [isPrivate ? "groups:write" : "channels:manage"]),
  ...(joinFirst ? ["channels:join"] : []),
];

/** Slack lists a token's scopes in a header. Checking first avoids asking for approval of something that must fail. */
export async function requireScopes(botToken: string, needed: string[], signal: AbortSignal) {
  let granted: string[] | undefined;
  const api = verificationApi(signal)!;
  const response = await callSlackApi({ botToken, operation: "auth.test", body: {}, api: { async fetch(input, init) {
    const response = await api.fetch!(input, init);
    granted = response.headers.get("x-oauth-scopes")?.split(",").map(scope => scope.trim());
    return response;
  } } }).catch(() => undefined);
  if (granted && needed.some(scope => !granted!.includes(scope))) throw new MissingScope(RECONNECT);
  return response?.ok === true;
}

function person(contact: SlackContact): Person | undefined {
  const name = slackLabel(contact.slackDisplayName) || slackLabel(contact.slackRealName) || slackLabel(contact.slackHandle);
  return name ? { id: contact.slackUserId, name, handle: slackLabel(contact.slackHandle) } : undefined;
}

const label = ({ name, handle }: Person) => handle && handle !== name ? `${name} (@${handle})` : name;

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
  if (!info?.ok) throw new Error("Slack could not verify everyone right now. Try again shortly.");
  const user = info.user as SlackUser;
  const contact = slackContact(user, id, teamId);
  const result = contact && person(contact);
  if (!result) throw new Error(PERSON);
  return { person: result, isWorkspaceAdmin: Boolean(user.is_admin || user.is_owner || user.is_primary_owner) };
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
  if (room.audience !== "public" && room.audience !== "private") throw new Error("Waka can only do this in channels of this workspace, not in shared channels or group DMs.");
  if (room.audience === "private" && chat.audience !== "direct" && chat.channelId !== id) {
    throw new Error("To protect private channels, ask for this inside that channel or in a one-to-one DM with Waka.");
  }
  if (room.archived) throw new Error("That channel is archived.");
  return { id, name: room.channelName ?? id, isPrivate: room.audience === "private", joined: !!room.isMember };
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
  if (request.action === "join" && channel?.joined) throw new Error(`Waka is already in <#${channel.id}>.`);
  const isPrivate = channel?.isPrivate ?? (request.action === "create" && request.isPrivate);
  if (pinned && pinned.isPrivate !== isPrivate) throw new Error(CHANGED);
  const joinFirst = !!channel && !channel.joined;
  try {
    await requireScopes(botToken, requiredScopes(request, isPrivate, joinFirst), deadline);
  } catch (error) {
    if (error instanceof MissingScope) finished(auth, key, request, isPrivate, "blocked", "missing_scope");
    throw error;
  }
  const ids = pinned ? pinned.people.map(({ id }) => id)
    : request.action === "join" ? [] : await resolvePeople(botToken, teamId, request.people, deadline);
  // Guests can be team members too, but must not create channels or add people.
  const [requester, ...people] = await Promise.all(
    [slackUserId, ...ids.filter(id => request.action !== "create" || id !== slackUserId)].map(id => fullMember(botToken, teamId, id, deadline)));
  if (request.action === "create" && !requester.isWorkspaceAdmin) throw new Error(ADMIN_ONLY);
  const plan: ChannelPlan = pinned ? { ...pinned, joinFirst } : {
    connectionId, requester: requester.person, request, channelId: channel?.id, isPrivate, joinFirst, people: people.map(({ person }) => person),
    channelName: channel?.name ?? (request.action === "create" ? request.name : ""),
  };
  return { plan, botToken };
}

export function channelPlanPrompt({ request, requester, people, channelName, isPrivate, joinFirst }: ChannelPlan, locale: Locale) {
  const copy = SLACK_CHANNEL_COPY[locale];
  const channel = `${copy.channel}#${channelName}`;
  if (request.action === "join") return [copy.join, channel, copy.joinNote].join("\n");
  const names = people.map(label);
  if (request.action === "create") {
    return [isPrivate ? copy.createPrivate : copy.createPublic, channel,
      copy.people + [`${requester.name} (${copy.you})`, ...names].join(", "), ...(isPrivate ? [] : [copy.publicNote])].join("\n");
  }
  return [copy.invite, channel, copy.people + names.join(", "),
    ...(isPrivate ? [copy.historyNote] : []), ...(joinFirst ? [copy.joinFirst] : [])].join("\n");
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
    notAdded: missing.map(label), message: [...(codes.some(Boolean) ? ["The requester approved this on the card, but Slack did not add everyone."] : []), ...new Set(codes.map(code => failed(code).message))].join(" ") };
}

type Outcome = "success" | "partial" | "failed" | "unconfirmed" | "blocked";
function finished(auth: MemberAuth, key: string, request: ChannelRequest, isPrivate: boolean, outcome: Outcome, code?: string) {
  const count = request.action === "join" ? 0 : request.people.length;
  captureProductEvent("waka_slack_channel_action_finished", agentActor(auth.current, key), {
    channel: "slack", action: request.action, visibility: isPrivate ? "private" : "public", outcome,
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
  return result;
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
  const { outcome, code, ...added } = await invite(botToken, plan.channelId!, plan.people, signal);
  return { outcome, code, result: { ok: outcome === "success" || outcome === "partial", status: outcome, channel,
    ...(plan.joinFirst && { wakaJoined: true }), ...added } };
}
