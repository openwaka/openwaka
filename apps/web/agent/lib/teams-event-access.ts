import { db, type tables } from "@waka/db";
import { z } from "zod";

import { readTeamsSettings, teamsEnabled } from "../../lib/teams-config";
import { teamsVerificationDeadline } from "./teams-channel-members";
import { installedTeamsHandle, validService, verificationFetch } from "./teams-directory";
import { isTeamsShared, teamsChannelHost, teamsSharedChannel } from "./teams-history";
import { teamsPersonAllowed, teamsProfileMatchesUser, teamsRoster, teamsUserColumns } from "./teams-member";
import { plainPlaceName, TeamsReachError, teamsPlaceLabel } from "./teams-reach";
import { listTeams } from "./teams-rooms";

type Connection = typeof tables.teamsConnection.$inferSelect;

const id = z.string().min(1);
const activity = z.object({
  type: z.literal("message"), channelId: z.literal("msteams"), id, text: z.string(), timestamp: z.string().optional(), replyToId: id.nullish(),
  from: z.object({ id, aadObjectId: id, name: z.string().nullish(), role: z.string().nullish() }),
  recipient: z.object({ id }),
  conversation: z.object({ id, conversationType: z.literal("channel") }),
  channelData: z.object({ tenant: z.object({ id }) }),
});

/** A message that a person wrote in a channel. Bots, Waka included, never start a handler. */
export function teamsEventMessage(raw: unknown) {
  const event = activity.safeParse(raw).data;
  if (!event || teamsSharedChannel(raw)) return null;
  const { from, recipient, conversation } = event;
  // Teams marks a mention as <at>Name</at>, and the next word can follow without a space.
  const text = event.text.replace(/<\/at>(?=[\p{L}\p{N}])/giu, " ").replace(/<\/?at[^>]*>/gi, "").trim();
  if (!text || from.id === recipient.id || from.id.startsWith("28:") || from.role?.toLowerCase() === "bot") return null;
  const [channel, root] = conversation.id.split(";messageid=");
  const thread = event.replyToId ?? root;
  return {
    tenantId: event.channelData.tenant.id, botId: recipient.id, sender: { id: from.id, aadObjectId: from.aadObjectId },
    message: { channel: channel!, id: event.id, user: from.name?.trim() || "Teams member", text, timestamp: event.timestamp,
      ...(thread && thread !== event.id && { replyTo: thread }) },
  };
}

/**
 * The people in a channel right now, or undefined when Teams cannot confirm that all of them are internal.
 * `raw` names the channel's owning group and must come from Teams.
 */
export async function teamsChannelReaders(link: Connection, channelId: string, raw: unknown, caller?: AbortSignal) {
  const settings = readTeamsSettings();
  const { organizationId, teamsTenantId, botId, serviceUrl } = link;
  if (!settings || !botId || !validService(serviceUrl) || !await teamsEnabled(organizationId)) return;
  const room = { orgId: organizationId, connectionId: link.id, room: channelId };
  if (!await teamsChannelHost(room, raw)) return;
  const signal = teamsVerificationDeadline(caller);
  const handle = installedTeamsHandle(settings, {
    tenantId: teamsTenantId, conversationId: channelId, conversationType: "channel", serviceUrl, bot: { id: botId },
  }, signal, verificationFetch);
  const roster = await teamsRoster(handle, channelId, teamsTenantId, botId, signal).catch(() => null);
  if (!roster) return;
  /** The person on the roster who is this member, when they may use Waka in Teams. */
  async function memberPerson(memberId: string) {
    const member = await db.query.member.findFirst({
      where: { id: memberId, organizationId }, columns: {}, with: { user: teamsUserColumns },
    });
    const person = member && roster!.find(entry => teamsProfileMatchesUser(entry, member.user));
    return person && await teamsPersonAllowed(link.id, person) ? person : undefined;
  }
  return {
    memberPerson,
    /** Someone on the roster by their directory ID, when they may use Waka in Teams. */
    async directoryPerson(id: string) {
      const person = roster.find(entry => entry.aadObjectId.toLowerCase() === id.toLowerCase());
      return person && await teamsPersonAllowed(link.id, person) ? person : undefined;
    },
    includesPerson: (sender: { id: string; aadObjectId: string }) =>
      roster.some(person => person.id === sender.id && person.aadObjectId === sender.aadObjectId),
    includesMember: async (memberId: string) => !!await memberPerson(memberId),
  };
}

/** Find the one channel a member means, among the standard channels they can open and Waka was added to. */
export async function findTeamsEventChannel(organizationId: string, memberId: string, requested: string, caller: AbortSignal) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(40_000)]);
  const link = await db.query.teamsConnection.findFirst({ where: { organizationId } });
  if (!link) throw new TeamsReachError("Teams is not connected. Connect Teams in Channels first.");
  const wanted = plainPlaceName(requested);
  const label = (team: string, channel: string) => teamsPlaceLabel({ id: "", scope: "channel", team, channel });
  const { teams } = await listTeams(organizationId, signal);
  const candidates = teams.flatMap(({ name: team, groupId, conversations }) => !groupId ? [] : conversations
    .filter(channel => (!channel.type || channel.type === "standard") &&
      (channel.id === requested || [channel.name, label(team, channel.name)].some(name => plainPlaceName(name) === wanted)))
    .map(channel => ({ id: channel.id, name: label(team, channel.name), groupId })));
  const readable: { id: string; name: string }[] = [];
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(candidates.slice(i, i + 4).map(async ({ groupId, ...channel }) => {
      if (await isTeamsShared({ orgId: organizationId, connectionId: link.id, room: channel.id })) return;
      const evidence = { channelData: { team: { aadGroupId: groupId }, channel: { id: channel.id } } };
      const readers = await teamsChannelReaders(link, channel.id, evidence, signal);
      if (await readers?.includesMember(memberId)) readable.push(channel);
    }));
  }
  if (readable.length > 1) {
    throw new TeamsReachError(`Several channels match: ${readable.map(channel => channel.name).sort().join("; ")}. Ask which one, then pass that full name.`);
  }
  if (!readable[0]) {
    throw new TeamsReachError("Setall could not confirm a Teams channel with that name for this person. Setall must be added to its team, they must belong to it with the email or Microsoft account they use in Setall, " +
      "and it must be a standard channel without outside participants. Nothing was created.");
  }
  return { teamsChannelId: readable[0].id, name: readable[0].name };
}
