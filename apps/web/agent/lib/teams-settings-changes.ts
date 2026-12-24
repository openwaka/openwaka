import { db } from "@waka/db";

import { setTeamsAccess, setTeamsFileAccess, teamsStatus } from "../../lib/api/teams-connection";
import { isAllowedModelId, modelDisplayName } from "../../lib/model-catalog";
import { usesModelEndpoint } from "../../lib/model-endpoint";
import { readTeamsAccess, saveTeamsAccess, teamsAccessPatch } from "../../lib/teams-access";
import { teamsAppOrigin, teamsEnabled } from "../../lib/teams-config";
import type { Actor, Change, Input } from "../tools/workspace_settings";
import { saveTeamsChannelModel, teamsChannelRooms } from "./teams-rooms";

async function connection({ organizationId }: Actor) {
  const link = await db.query.teamsConnection.findFirst({ where: { organizationId }, columns: { id: true } });
  if (!link || !await teamsEnabled(organizationId)) throw new Error("Microsoft Teams is not connected for this team.");
  return link.id;
}

function requirePrivateChat(actor: Actor) {
  if (actor.sharedRoom) throw new Error("Teams access and channel lists are available only in a private chat with Waka or on the web.");
}

const channels = (actor: Actor) => teamsChannelRooms(actor.organizationId, AbortSignal.timeout(15_000))
  .catch(() => { throw new Error("Microsoft Teams did not return its channels. Try again later. Nothing changed."); });

export async function teamsSettings(actor: Actor) {
  const { connectionId, allowAutoJoin, allowExternalConnections, fileReadEnabled } = await teamsStatus(actor.organizationId, true);
  if (!connectionId || !await teamsEnabled(actor.organizationId)) throw new Error("Microsoft Teams is not connected for this team.");
  const switches = { allowAutoJoin, allowExternalConnections, fileReadEnabled, fileConsent: (teamsAppOrigin() ?? "") + "/channels" };
  if (actor.sharedRoom) return switches;
  const access = await readTeamsAccess(connectionId);
  return {
    ...switches,
    access: { everyoneInTheTeam: !access.allowed.length, adminsAlwaysAllowed: true, ...access },
    channels: (await channels(actor)).map(({ name, teamName, defaultModel }) => ({ name, team: teamName, defaultModel })),
    note: "A Teams team appears after Waka is added to it or first used in one of its channels. Private chats and group chats have no channel model.",
  };
}

const plain = (value: string) => value.replace(/^#/, "").trim().toLowerCase();

export async function changeTeamsModel(actor: Actor, { channel: wanted, teamsTeam, defaultModel }: Input): Promise<Change> {
  if (usesModelEndpoint(process.env)) throw new Error("This deployment uses a single model.");
  if (!wanted?.trim() || defaultModel === undefined) throw new Error("Pass the Teams channel's name and a model.");
  if (defaultModel !== null && !isAllowedModelId(defaultModel, process.env)) throw new Error("That model is not available. Use an id from get_settings.");
  const connectionId = await connection(actor);
  const matches = (await channels(actor)).filter(item => plain(item.name) === plain(wanted) && (!teamsTeam || plain(item.teamName) === plain(teamsTeam)));
  if (matches.length > 1) throw new Error(`Several Teams teams have this channel: ${matches.map(item => item.teamName).join(", ")}. Ask which one, then pass teamsTeam.`);
  const [channel] = matches;
  if (!channel) throw new Error(`Waka is not in a Teams channel named "${wanted}".`);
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
    throw new Error("This empties the list of allowed people, which opens Waka in Teams to everyone. That is done in Chat apps on the web. Nothing changed.");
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

const switches = {
  en: { allowAutoJoin: "Let people join from Teams", allowExternalConnections: "Connected apps in external Teams conversations", fileReadEnabled: "Read shared Teams files",
    join: "Eligible employees can join this team by messaging Waka.", external: "Members can use approved team apps in conversations with outsiders. Outsiders see replies after private review." },
  zh: { allowAutoJoin: "允许从 Teams 加入团队", allowExternalConnections: "在 Teams 外部对话中使用已连接的应用", fileReadEnabled: "读取 Teams 共享文件",
    join: "符合条件的员工可以通过给 Waka 发消息加入团队。", external: "成员可以在外部对话中使用已获外部授权的团队应用。私下审核回复后，外部人员也能看到结果。" },
  "pt-BR": { allowAutoJoin: "Permitir entrada pelo Teams", allowExternalConnections: "Aplicativos conectados em conversas externas do Teams", fileReadEnabled: "Ler arquivos compartilhados no Teams",
    join: "Funcionários elegíveis podem entrar na equipe ao falar com a Waka.", external: "Membros podem usar aplicativos permitidos em conversas externas. Pessoas de fora veem as respostas após revisão privada." },
  de: { allowAutoJoin: "Beitritt über Teams zulassen", allowExternalConnections: "Verbundene Apps in externen Teams-Unterhaltungen", fileReadEnabled: "Geteilte Teams-Dateien lesen",
    join: "Berechtigte Beschäftigte können dem Team durch eine Nachricht an Waka beitreten.", external: "Mitglieder können freigegebene Apps in externen Chats nutzen. Externe sehen Antworten nach privater Prüfung." },
};

export async function changeTeamsSetting(actor: Actor, { teamsSetting: key, enabled }: Input): Promise<Change> {
  if (!key || enabled === undefined) throw new Error("Pass teamsSetting and enabled.");
  const current = await teamsStatus(actor.organizationId, true);
  const id = current.connectionId;
  if (!id || !await teamsEnabled(actor.organizationId)) throw new Error("Microsoft Teams is not connected for this team.");
  if (current[key] === enabled) throw new Error("This is already the setting. Nothing changed.");
  if (key === "fileReadEnabled" && enabled) throw new Error("Microsoft consent is required. Open " + (teamsAppOrigin() ?? "") + "/channels");
  if (key === "allowExternalConnections" && enabled && !current.externalRooms) throw new Error("External Teams conversations are unavailable.");
  return {
    heading: "team",
    lines: (labels, locale) => {
      const copy = switches[locale];
      return [{ label: copy[key], from: enabled ? labels.off : labels.on, to: enabled ? labels.on : labels.off },
        ...(enabled ? [key === "allowAutoJoin" ? copy.join : copy.external] : [])];
    },
    pin: [id, key, current[key], enabled],
    async apply() {
      const result = key === "fileReadEnabled" ? await setTeamsFileAccess(actor, id, null)
        : await setTeamsAccess(actor, id, key === "allowAutoJoin" ? { allowAutoJoin: enabled } : { allowExternalConnections: enabled });
      if (result !== "ok") throw new Error("Access or the Teams connection changed. Nothing changed.");
      return { [key]: enabled };
    },
  };
}
