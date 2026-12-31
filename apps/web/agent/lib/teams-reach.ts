import { db } from "@waka/db";
import { teamsChannel, type TeamsHandle } from "eve/channels/teams";
import { z } from "zod";

import type { Locale } from "../../lib/locale";
import { readTeamsSettings } from "../../lib/teams-config";
import { slackAttribution, slackSenderDetails } from "./slack-attribution";
import { teamsChecked } from "./teams-channel-members";
import { teamsHandle, teamsRetryCheck, verifyRoom } from "./teams-directory";
import { isTeamsShared, teamsChannelHost } from "./teams-history";
import { connectorFetch } from "./teams-messaging";
import { listTeams } from "./teams-rooms";
import { scheduledTeamsPrincipal, teamsRun } from "./teams-scheduled";
import { memberScope, requireMember, type MemberAuth } from "./tool-support";

type Scope = "personal" | "channel" | "groupChat";
type Verified = NonNullable<Awaited<ReturnType<typeof verifyRoom>>>;
type Person = Verified["roster"][number];

/** A channel or group chat that the requester belongs to and Waka can use. */
export type TeamsPlace = { id: string; scope: "channel" | "groupChat"; channel?: string; team?: string; people?: string[] };
export type TeamsTarget = Verified & { place: TeamsPlace; attrs: Record<string, string> };

/** Safe to show to the model. Everything else stays a generic failure. */
export class TeamsReachError extends Error {}

const identity = z.object({ teamsConnectionId: z.string(), teamsTenantId: z.string(), teamsUserId: z.string(), teamsAadObjectId: z.string() });

/**
 * The verified conversation a request comes from. What it may reach depends on who can read the answer:
 * a private chat reaches everything its member can open, a channel only the standard channels of its own
 * Teams team, and a group chat only itself.
 */
export async function teamsSource(auth: MemberAuth, signal: AbortSignal) {
  const current = auth.current;
  const scope = memberScope(auth);
  if (!scope || current?.authenticator !== "waka-teams" || current.attributes.teamsExternalFingerprint !== undefined) return;
  let userId: string, memberId: string, home, verified: Verified | undefined;
  if (scheduledTeamsPrincipal(current)) {
    home = await teamsRun(current, signal);
    if (!home) return;
    ({ userId, memberId } = home);
  } else {
    const member = await requireMember(auth);
    if (!member.userId || !member.memberId) return;
    ({ userId, memberId } = { userId: member.userId, memberId: member.memberId });
    verified = await verifyRoom(member.orgId, userId, current.attributes, signal);
    home = verified?.destination;
  }
  const ids = identity.safeParse(current.attributes).data;
  if (!home || !ids) return;
  return { orgId: scope.orgId, userId, memberId, ids, room: home.room, scope: home.scope as Scope, serviceUrl: home.serviceUrl, verified };
}
export type TeamsSource = NonNullable<Awaited<ReturnType<typeof teamsSource>>>;

function roomAttrs(source: TeamsSource, scope: Scope, id: string) {
  return { ...source.ids, teamsConversationType: scope, teamsConversationId: id, teamsServiceUrl: source.serviceUrl };
}

// Each check reads the member list again, and Teams limits how often. The current room was checked when this call began.
const verify = async (source: TeamsSource, scope: Scope, id: string, signal: AbortSignal) =>
  id === source.room && source.verified ? source.verified : verifyRoom(source.orgId, source.userId, roomAttrs(source, scope, id), signal).catch(() => undefined);

async function each<T>(items: T[], size: number, run: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(run));
}

/** Leaves time to answer with what was found before the tool's own limit. */
const REACH_MS = 40_000;

const placeCopy: Record<Locale, { channel: string; group: string; chat: (people: string) => string }> = {
  en: { channel: "this channel", group: "this group chat", chat: people => `group chat with ${people}` },
  zh: { channel: "此频道", group: "此群聊", chat: people => `与 ${people} 的群聊` },
  "pt-BR": { channel: "este canal", group: "este chat em grupo", chat: people => `chat em grupo com ${people}` },
  de: { channel: "dieser Kanal", group: "dieser Gruppenchat", chat: people => `Gruppenchat mit ${people}` },
};

/** Teams gives apps no group chat names, so its people stand in for one. A place without either is the current one. */
export function teamsPlaceLabel({ scope, team, channel, people }: TeamsPlace, locale: Locale = "en", everyone = false) {
  const labels = placeCopy[locale];
  if (scope === "channel") return channel ? `${team} › ${channel}` : labels.channel;
  const shown = everyone ? people : people?.slice(0, 4);
  return people?.length && shown ? labels.chat(shown.join(", ") + (people.length > shown.length ? ` +${people.length - shown.length}` : "")) : labels.group;
}

const personName = (person: Person) => person.name?.trim() || person.email || "Teams member";

/**
 * Everything the requester may name from here, with the people in each place. Rooms with outsiders are left out.
 * `only` checks a single place. `complete` is false when Teams did not answer for some of them.
 */
async function reach(source: TeamsSource, caller: AbortSignal, only?: string) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(REACH_MS)]);
  let complete = true;
  const check = async (scope: Scope, id: string) => {
    const { value, unanswered } = await teamsChecked(() => verify(source, scope, id, signal));
    if (unanswered) complete = false;
    return value;
  };
  const rooms = await db.query.teamsRoom.findMany({ where: { connectionId: source.ids.teamsConnectionId } });
  const here = rooms.find(room => room.conversationId === source.room);
  const places: TeamsPlace[] = [], people: Person[] = [];
  const chatOnly = rooms.some(room => room.conversationId === only && !room.teamId);
  if (source.scope !== "groupChat" && !chatOnly && (source.scope === "personal" || here?.teamId)) {
    const { teams } = await listTeams(source.orgId, signal, here?.teamId ?? undefined);
    await each(teams.filter(team => !only || team.conversations.some(channel => channel.id === only)), 4, async ({ key, name, groupId, conversations }) => {
      if (!groupId) return;
      const binding = (room: string) => ({ orgId: source.orgId, connectionId: source.ids.teamsConnectionId, room });
      // Everyone in a team belongs to its standard channels, so its General channel answers for all of them.
      // The Connector names the owning group here, as it does in a signed activity.
      const bind = (room: string) => teamsChannelHost(binding(room), { channelData: { team: { aadGroupId: groupId }, channel: { id: room } } });
      if (!await bind(key)) return;
      const general = await check("channel", key);
      if (!general) return;
      people.push(...general.roster);
      await each(conversations.filter(channel => channel.name && (!channel.type || channel.type === "standard")), 4, async channel => {
        if (await isTeamsShared(binding(channel.id)) || !await bind(channel.id)) return;
        places.push({ id: channel.id, scope: "channel", channel: channel.name!, team: name });
      });
    });
  }
  const chats = source.scope === "personal" ? rooms.filter(room => !room.teamId && (!only || room.conversationId === only))
    : source.scope === "groupChat" ? [{ conversationId: source.room }] : [];
  await each(chats, 8, async ({ conversationId }) => {
    const chat = await check("groupChat", conversationId);
    if (!chat) return;
    people.push(...chat.roster);
    places.push({ id: conversationId, scope: "groupChat",
      people: chat.roster.filter(person => person.aadObjectId !== source.ids.teamsAadObjectId).map(personName).sort() });
  });
  if (signal.aborted) complete = false;
  return { places: places.sort((a, b) => teamsPlaceLabel(a, "en", true).localeCompare(teamsPlaceLabel(b, "en", true))), people, complete };
}

export async function reachableTeamsPlaces(source: TeamsSource, signal: AbortSignal) {
  const { places, complete } = await reach(source, signal);
  return { places, complete };
}

export const plainPlaceName = (value: string) => value.replace(/^#/, "").replace(/\s*[›>/]\s*/g, "›").replace(/\s+/g, " ").trim().toLowerCase();

const unchecked = () => new TeamsReachError("Teams did not answer for every team and group chat, so the result is incomplete. Try again shortly, or ask Setall in that conversation.");

/**
 * Find one place by name, "Team › Channel" or ID, and verify it again. `pinned` skips names after an approval.
 * `posting` needs a name that identifies the place on the approval card.
 */
export async function resolveTeamsPlace(source: TeamsSource, requested: string | undefined, signal: AbortSignal,
  { pinned, posting = false }: { pinned?: string; posting?: boolean } = {}): Promise<TeamsTarget> {
  const ref = pinned ?? requested?.trim();
  let place: TeamsPlace | undefined;
  if (!ref || ref.toLowerCase() === "current" || (ref === source.room && source.scope !== "personal")) {
    if (source.scope === "personal") throw new TeamsReachError("Say which channel or group chat. Call list_teams_rooms to see them.");
    place = { id: source.room, scope: source.scope };
    // The card can go to a private chat, where "this channel" says nothing.
    if (posting) {
      const { places, complete } = await reach(source, signal, source.room);
      place = places.find(item => item.id === source.room);
      if (!place && !complete) throw unchecked();
      if (!place) throw new TeamsReachError("Setall cannot read this conversation's name, so it cannot ask for approval of a separate post here. Answer in this conversation instead.");
    }
  } else {
    const { places, complete } = await reach(source, signal, pinned);
    const full = (item: TeamsPlace) => teamsPlaceLabel(item, "en", true);
    const exact = places.filter(item => item.id === ref);
    const matches = exact.length || pinned ? exact
      : places.filter(item => [teamsPlaceLabel(item), full(item), item.channel ?? ""].some(name => plainPlaceName(name) === plainPlaceName(ref)));
    const names = [...new Set(matches.map(full))];
    if (names.length > 1) throw new TeamsReachError(`Several places match: ${names.slice(0, 10).join("; ")}. Ask which one, then pass that full name.`);
    place = matches[0];
    // An ID does not help: the person approving could not tell the two apart either.
    if (place && !pinned && (matches.length > 1 || (posting && places.some(item => item !== place && plainPlaceName(full(item)) === plainPlaceName(names[0]!))))) {
      throw new TeamsReachError(`More than one place is called ${names[0]}, so Setall cannot tell which one is meant. Ask the person to mention Setall in that conversation instead.`);
    }
    if (!complete && !pinned && (posting || !place)) throw unchecked();
  }
  const verified = place && await verify(source, place.scope, place.id, signal);
  if (!place || !verified) {
    throw new TeamsReachError(source.scope === "personal"
      ? "No Teams channel or group chat with that name is available to this person. Setall must be added there, they must belong to it, and it must have no outside participants. Call list_teams_rooms to see the available names, then try again."
      : "That place is not available from this conversation. " + (source.scope === "channel"
        ? "Only standard channels of this Teams team can be used here." : "Only this group chat can be used here.") + " For others, ask in a private chat with Setall.");
  }
  return { ...verified, place, attrs: roomAttrs(source, place.scope, place.id) };
}

const words = (value: string) => value.toLowerCase().split(/\s+/).filter(Boolean);

/** Find a colleague who shares a reachable place with the requester. */
async function resolveTeamsPerson(source: TeamsSource, requested: string, signal: AbortSignal, pinned?: string) {
  let people: Person[], complete = true;
  if (source.scope === "personal") ({ people, complete } = await reach(source, signal));
  else people = (await verify(source, source.scope, source.room, signal))?.roster ?? [];
  const unique = [...new Map(people.map(person => [person.aadObjectId, person])).values()];
  const wanted = requested.trim().replace(/^@/, "").toLowerCase();
  const exact = unique.filter(person => pinned ? person.id === pinned
    : [person.name, person.email, person.userPrincipalName].some(value => value?.trim().toLowerCase() === wanted));
  const matches = exact.length || pinned ? exact : unique.filter(person => {
    const name = words(person.name ?? "");
    return words(wanted).every(part => name.includes(part));
  });
  if (matches.length === 1) return matches[0]!;
  if (matches.length) {
    throw new TeamsReachError(`Several people match: ${matches.slice(0, 10).map(person => [person.name, person.email && `(${person.email})`].filter(Boolean).join(" ")).join("; ")}. Ask which one, then pass their email.`);
  }
  if (!complete) throw unchecked();
  throw new TeamsReachError(source.scope === "personal"
    ? "No colleague with that name shares a Teams team or group chat with this person and Setall. Ask for their email or full name."
    : "Nobody with that name is in this conversation. For other colleagues, ask in a private chat with Setall.");
}

export type TeamsDraft = {
  kind: "room" | "person"; target: string; label: string; detail?: string;
  requested: string; body: string; senderName: string; locale: Locale;
};

const SHOWN = 3000;
const copy = {
  en: { room: (name: string) => `Post to ${name} in Teams?`, person: (name: string) => `Send a Teams message to ${name}?`, to: "Recipient: ", cut: (total: string) => `Only the first ${SHOWN} of ${total} characters are shown.` },
  zh: { room: (name: string) => `发布到 Teams：${name}？`, person: (name: string) => `给 ${name} 发送 Teams 私信吗？`, to: "收件人：", cut: (total: string) => `仅显示前 ${SHOWN} 个字符，全文共 ${total} 个字符。` },
  "pt-BR": { room: (name: string) => `Publicar em ${name} no Teams?`, person: (name: string) => `Enviar uma mensagem no Teams para ${name}?`, to: "Destinatário: ", cut: (total: string) => `Mostrando só os primeiros ${SHOWN} de ${total} caracteres.` },
  de: { room: (name: string) => `In Teams posten: ${name}?`, person: (name: string) => `Teams-Nachricht an ${name} senden?`, to: "Empfänger: ", cut: (total: string) => `Nur die ersten ${SHOWN} von ${total} Zeichen werden angezeigt.` },
};

const delivered = (draft: TeamsDraft) => draft.body + "\n\n" + slackAttribution(draft);

export function teamsDraftPrompt(draft: TeamsDraft) {
  const text = delivered(draft), labels = copy[draft.locale];
  return [labels[draft.kind](draft.label), ...(draft.detail ? [labels.to + draft.detail] : []),
    ...(text.length > SHOWN ? [text.slice(0, SHOWN).replace(/[\uD800-\uDBFF]$/, "") + "…", labels.cut(String(text.length))] : [text])].join("\n");
}

/** The message as the check reads it. Places with outside participants never get this far. */
export function teamsDraftCall({ kind, label, detail, body }: TeamsDraft) {
  const room = kind === "room";
  return {
    action: room ? "post_to_teams_room" : "send_teams_dm", send: true,
    description: room ? "Posts a new message in the person's name in a Microsoft Teams channel or group chat." : "Sends a private Microsoft Teams message in the person's name.",
    reaches: room ? "colleagues in 1 internal Teams conversation" : "1 colleague", input: { to: detail ?? label, text: body },
  };
}

type Input = { kind: TeamsDraft["kind"]; requested: string; body: string };

async function interactiveSource(auth: MemberAuth, signal: AbortSignal) {
  const source = auth.current && !scheduledTeamsPrincipal(auth.current) ? await teamsSource(auth, signal) : undefined;
  if (!source) throw new TeamsReachError("This Teams conversation could not be verified.");
  return source;
}

/** Resolve the destination before asking, so the card shows where the message really goes. */
export async function prepareTeamsDraft(auth: MemberAuth, input: Input, signal: AbortSignal): Promise<TeamsDraft> {
  const source = await interactiveSource(auth, signal);
  const sender = await slackSenderDetails(source.userId, input.body);
  if (!sender) throw new TeamsReachError("Could not verify the sender's name.");
  if (input.kind === "person") {
    const person = await resolveTeamsPerson(source, input.requested, signal);
    const label = personName(person);
    return { ...input, ...sender, target: person.id, label, detail: person.email ? `${label} (${person.email})` : label };
  }
  const { place } = await resolveTeamsPlace(source, input.requested, signal, { posting: true });
  return { ...input, ...sender, target: place.id, label: teamsPlaceLabel(place, sender.locale, true) };
}

async function openPrivateChat(handle: TeamsHandle, tenant: string, botId: string, userId: string) {
  const response = await handle.request("/v3/conversations", {
    tenantId: tenant, bot: { id: botId }, isGroup: false, members: [{ id: userId }], channelData: { tenant: { id: tenant } },
  });
  // Teams refuses people who cannot receive messages from this app. Nothing was sent.
  return response.ok ? z.object({ id: z.string().min(1) }).safeParse(response.body).data?.id : undefined;
}

/** Send exactly what was approved. A change in access, destination or text needs a new approval. */
export async function sendTeamsDraft(auth: MemberAuth, input: Input, draft: TeamsDraft, signal: AbortSignal) {
  if (draft.kind !== input.kind || draft.requested !== input.requested || draft.body !== input.body) {
    throw new TeamsReachError("The approved Teams message changed. Request a new approval.");
  }
  const check = async () => {
    const source = await interactiveSource(auth, signal);
    if (draft.kind === "room") return (await resolveTeamsPlace(source, undefined, signal, { pinned: draft.target })).destination;
    await resolveTeamsPerson(source, "", signal, draft.target);
    return (await verify(source, source.scope, source.room, signal))?.destination;
  };
  const destination = await check();
  const settings = readTeamsSettings();
  if (!destination || !settings) throw new TeamsReachError("Teams is unavailable. Nothing was sent.");
  const channel = teamsChannel({
    credentials: { appId: settings.appId, appPassword: settings.appPassword, tenantId: settings.connectorTenant },
    api: { fetch: (url, options) => connectorFetch(url, { ...options, signal }) },
  });
  const base = { serviceUrl: destination.serviceUrl, bot: { id: destination.botId }, tenantId: destination.tenant, replyToActivityId: null };
  let state = { ...base, conversationType: destination.scope as Scope, conversationId: destination.room };
  if (draft.kind === "person") {
    const dm = await openPrivateChat(teamsHandle(channel, state), destination.tenant, destination.botId, draft.target);
    if (!dm) return { ok: false, error: "teams_recipient_unavailable", message: `Teams did not let Setall message ${draft.label}. Nothing was sent. They may need to add Setall first.` };
    state = { ...base, conversationType: "personal", conversationId: dm };
  }
  signal.throwIfAborted();
  try {
    const { id } = await teamsRetryCheck.run(() => check().then(Boolean, () => false), () => teamsHandle(channel, state).sendActivity(delivered(draft)));
    if (!id) throw new Error("Missing Teams receipt");
    return { ok: true, status: "sent", to: draft.label };
  } catch {
    // Teams may have accepted the message. Never send it twice.
    return { ok: false, error: "teams_send_failed", message: "Delivery could not be confirmed. Check Teams before sending again." };
  }
}
