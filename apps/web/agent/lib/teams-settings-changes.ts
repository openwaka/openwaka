import { db } from "@waka/db";

import { teamsStatus } from "../../lib/api/teams-connection";
import { PAID_MODEL_MESSAGE, paidModelsLocked, requiresPaidModel } from "../../lib/model-access";
import { isAllowedModelId, modelDisplayName } from "../../lib/model-catalog";
import { usesModelEndpoint } from "../../lib/model-endpoint";
import { consoleUrl, withOrg } from "../../lib/org-link";
import { readTeamsAccess, saveTeamsAccess, teamsAccessPatch } from "../../lib/teams-access";
import { teamsAppOrigin, teamsEnabled } from "../../lib/teams-config";
import type { Actor, Change, Input } from "../tools/workspace_settings";
import { movedToPrivate } from "./private-chat";
import { saveTeamsChannelModel, teamsChannelRooms } from "./teams-rooms";
import type { MemberAuth } from "./tool-support";

async function connection({ organizationId }: Actor) {
  const link = await db.query.teamsConnection.findFirst({ where: { organizationId }, columns: { id: true } });
  if (!link || !await teamsEnabled(organizationId)) throw new Error("Microsoft Teams is not connected for this team.");
  return link.id;
}

function requirePrivateChat(actor: Actor) {
  if (actor.sharedRoom) throw new Error(movedToPrivate("Teams access lists are available only in a private chat with Setall or in Chat apps on the web.",
    actor.privateChatUrl, consoleUrl("/channels", actor.organizationId)));
}

const channels = (actor: Actor) => teamsChannelRooms(actor.organizationId, AbortSignal.timeout(15_000))
  .catch(() => { throw new Error("Microsoft Teams did not return its channels. Try again later. Nothing changed."); });

export async function teamsSettings(actor: Actor, auth?: MemberAuth) {
  const { connectionId, allowAutoJoin, allowExternalConnections, fileReadEnabled } = await teamsStatus(actor.organizationId, true);
  if (!connectionId || !await teamsEnabled(actor.organizationId)) throw new Error("Microsoft Teams is not connected for this team.");
  const switches = { allowAutoJoin, allowExternalConnections, fileReadEnabled, changeSwitchesAt: (teamsAppOrigin() ?? "") + withOrg("/channels", actor.organizationId) };
  const allChannels = await channels(actor);
  const note = "A Teams team appears after Setall is added to it or first used in one of its channels. Private chats and group chats have no channel model.";
  if (actor.sharedRoom) {
    const attrs = auth?.current?.authenticator === "waka-teams" && auth.current.attributes.teamsConnectionId === connectionId
      ? auth.current.attributes : undefined;
    const currentChannelId = attrs?.teamsConversationType === "channel" && typeof attrs.teamsConversationId === "string"
      ? attrs.teamsConversationId.split(";")[0] : undefined;
    const currentTeamId = currentChannelId ? allChannels.find(item => item.id === currentChannelId)?.teamId : undefined;
    const shown = currentTeamId ? allChannels.filter(item => item.teamId === currentTeamId) : [];
    const otherTeamChannelsCount = allChannels.length - shown.length;
    return {
      ...switches,
      channels: shown.map(({ name, teamName, defaultModel }) => ({ name, team: teamName, defaultModel })),
      ...(otherTeamChannelsCount > 0 && {
        otherTeamChannelsCount,
        otherChannelsNote: movedToPrivate(
          `${otherTeamChannelsCount} channel${otherTeamChannelsCount === 1 ? "" : "s"} in other Microsoft Teams teams are not listed in shared rooms. View all channels in a private chat with Setall or in Chat apps on the web.`,
          actor.privateChatUrl, consoleUrl("/channels", actor.organizationId),
        ),
      }),
      note,
    };
  }
  const access = await readTeamsAccess(connectionId);
  return {
    ...switches,
    access: { everyoneInTheTeam: !access.allowed.length, adminsAlwaysAllowed: true, ...access },
    channels: allChannels.map(({ name, teamName, defaultModel }) => ({ name, team: teamName, defaultModel })),
    note,
  };
}

const plain = (value: string) => value.replace(/^#/, "").trim().toLowerCase();

export async function changeTeamsModel(actor: Actor, { channel: wanted, teamsTeam, defaultModel }: Input): Promise<Change> {
  if (usesModelEndpoint(process.env)) throw new Error("This deployment uses a single model.");
  if (!wanted?.trim() || defaultModel === undefined) throw new Error("Pass the Teams channel's name and a model.");
  if (defaultModel !== null && !isAllowedModelId(defaultModel, process.env)) throw new Error("That model is not available. Use an id from get_settings.");
  if (requiresPaidModel(defaultModel) && await paidModelsLocked(actor.organizationId)) throw new Error(PAID_MODEL_MESSAGE);
  const connectionId = await connection(actor);
  const matches = (await channels(actor)).filter(item => plain(item.name) === plain(wanted) && (!teamsTeam || plain(item.teamName) === plain(teamsTeam)));
  if (matches.length > 1) throw new Error(`Several Teams teams have this channel: ${matches.map(item => item.teamName).join(", ")}. Ask which one, then pass teamsTeam.`);
  const [channel] = matches;
  if (!channel) throw new Error(`Setall is not in a Teams channel named "${wanted}".`);
  if (channel.defaultModel === defaultModel) throw new Error("The channel already uses this setting. Nothing changed.");
  return {
    heading: "teamsModel",
    lines: labels => [
      { label: labels.channel, to: `${channel.teamName} › ${channel.name}` },
      { label: labels.defaultModel, from: channel.defaultModel ? modelDisplayName(channel.defaultModel) : labels.inherit, to: defaultModel ? modelDisplayName(defaultModel) : labels.inherit },
    ],
    pin: [connectionId, channel, defaultModel],
    async apply() {
      const saved = await saveTeamsChannelModel(actor, { connectionId, channelId: channel.id, teamId: channel.teamId, defaultModel });
      if (saved === "paid_plan_required") throw new Error(PAID_MODEL_MESSAGE);
      if (saved === "forbidden" || saved === "stale") throw new Error("Access or the Teams connection changed. Nothing was saved.");
      return { channel: channel.name, team: channel.teamName, defaultModel, appliesFrom: "the next message in the channel" };
    },
  };
}

export async function changeTeamsAccess(actor: Actor, input: Input): Promise<Change> {
  requirePrivateChat(actor);
  const parsed = teamsAccessPatch.shape.emails.safeParse(input.emails);
  if (!parsed.success || input.teamsAccess === undefined) throw new Error("Pass valid email addresses and teamsAccess.");
  const connectionId = await connection(actor);
  const current = await readTeamsAccess(connectionId);
  const next = input.teamsAccess;
  const state = (email: string) => current.allowed.includes(email) ? "allow" as const : current.blocked.includes(email) ? "block" as const : null;
  const people = [...new Set(parsed.data)].map(email => ({ email, from: state(email) })).filter(person => person.from !== next);
  if (!people.length) throw new Error("These people already have this setting. Nothing changed.");
  const leaving = people.filter(person => person.from === "allow").length;
  if (leaving && leaving === current.allowed.length) {
    throw new Error("This empties the list of allowed people, which opens Setall in Teams to everyone. That is done in Chat apps on the web. Nothing changed.");
  }
  return {
    heading: "teamsAccess",
    lines: labels => {
      const label = { allow: labels.allowed, block: labels.blocked };
      const show = (access: "allow" | "block" | null) => access ? label[access] : labels.notListed;
      return [
        ...people.map(({ email, from }) => ({ item: `${email} · ${show(from)} → ${show(next)}` })),
        ...(next === "allow" && !current.allowed.length ? [labels.onlyListed] : []),
      ];
    },
    pin: [connectionId, current, people, next],
    async apply() {
      const saved = await saveTeamsAccess(actor, { connectionId, emails: people.map(person => person.email), access: next });
      if (typeof saved === "string") throw new Error("Access or the Teams connection changed. Nothing was saved.");
      return { emails: people.map(person => person.email), teamsAccess: next, everyoneInTheTeam: !saved.restricted };
    },
  };
}
