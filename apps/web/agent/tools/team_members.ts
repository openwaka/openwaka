import { oomolTeamConfigFromEnv } from "@waka/connector-client";
import { db } from "@waka/db";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { paidModelsLocked } from "../../lib/model-access";
import { modelDisplayName, resolveStoredModelId } from "../../lib/model-catalog";
import { chatAudience, teamAudience, turnChatAudience } from "../lib/chat-audience";
import { teamsFollowEnabled } from "../lib/teams-history";
import { teamsRoomContacts } from "../lib/teams-directory";
import { teamDirectory } from "../lib/team-directory";
import { isExternalSlackSender, requireMember, type MemberAuth } from "../lib/tool-support";

async function directoryOrg(auth: MemberAuth, room: () => ReturnType<typeof chatAudience>) {
  if (isExternalSlackSender(auth)) return null;
  const scope = await requireMember(auth).catch(() => null);
  if (!scope || (scope.userId === null ? !auth.current?.attributes.scheduledOccurrenceId : !scope.memberId)) return null;
  const audience = await room();
  if (!audience.teamAllowed || !teamAudience(audience.audience)) return null;
  return scope.orgId;
}

const search = z.object({
  query: z.string().trim().min(1).max(100).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

function interactiveTeamsRoom(auth: MemberAuth) {
  const attrs = auth.current?.authenticator === "waka-teams" ? auth.current.attributes : undefined;
  return attrs && (attrs.teamsConversationType === "channel" || attrs.teamsConversationType === "groupChat") &&
    attrs.teamsExternalFingerprint === undefined && !attrs.eventRunId && !attrs.scheduledOccurrenceId && !attrs.scheduledSegmentId ? attrs : null;
}

async function teamsRoom(auth: MemberAuth, signal: AbortSignal) {
  const attrs = interactiveTeamsRoom(auth);
  if (!attrs) return;
  const scope = await requireMember(auth).catch(() => null);
  if (!scope?.memberId || !scope.userId) return;
  const room = await teamsRoomContacts(scope.orgId, scope.userId, attrs, signal).catch(() => undefined);
  if (!room || signal.aborted || !await requireMember(auth).catch(() => null)) return;
  return { ...room, orgId: scope.orgId, memberId: scope.memberId };
}

const unavailable = "This requires a verified internal Teams channel or group chat.";
const listRoom = defineTool({
  description: "Find people by name or email in this Teams conversation only. Returns up to 50 by default. This does not establish Setall membership.",
  inputSchema: search,
  async execute(input, ctx) {
    const room = await teamsRoom(ctx.session.auth, ctx.abortSignal);
    if (!room) throw new Error(unavailable);
    const { contacts } = room;
    const query = input.query?.toLowerCase();
    const matches = query ? contacts.filter(({ name, email }) =>
      name.toLowerCase().includes(query) || email?.toLowerCase().includes(query)) : contacts;
    const members = matches.slice(0, input.limit ?? 50);
    return { members, totalMatched: matches.length, truncated: members.length < matches.length };
  },
});

const roomSettings = defineTool({
  description: "Read how Setall posts and whether it can use team connections in this Teams conversation. Also reports whether unmentioned follow-ups are enabled and, in a channel, its own default model.",
  inputSchema: z.object({}).strict(),
  async execute(_input, ctx) {
    const room = await teamsRoom(ctx.session.auth, ctx.abortSignal);
    if (!room) throw new Error(unavailable);
    const { destination, orgId } = room;
    const unmentionedFollowUps = destination.scope === "groupChat" || await teamsFollowEnabled({
      orgId, connectionId: destination.installation, room: destination.room,
    });
    const channel = destination.scope === "channel" ? await db.query.teamsRoom.findFirst({
      where: { connectionId: destination.installation, conversationId: destination.room }, columns: { defaultModel: true },
    }) : undefined;
    const defaultModel = channel?.defaultModel && !await paidModelsLocked(orgId) ? resolveStoredModelId(channel.defaultModel, process.env) : null;
    const member = await db.query.member.findFirst({ where: { organizationId: orgId, id: room.memberId }, columns: { role: true } });
    const editable = destination.scope === "channel" && isOrgAdminRole(member?.role);
    return { unmentionedFollowUps, ...(defaultModel && { defaultModel: modelDisplayName(defaultModel) }), threadReplies: "direct", scheduledPosts: "original_thread", teamConnections: !!oomolTeamConfigFromEnv(process.env), editable };
  },
});

const listMembers = defineTool({
  description: "Look up team members and full members of the connected Slack workspace by name, email, handle or Slack ID. " +
    "Returns up to 50 by default. Never use this to infer channel membership.",
  inputSchema: search,
  async execute(input, ctx) {
    const auth = ctx.session.auth;
    // Do not reuse the turn's audience if the room has changed since tool discovery.
    const orgId = await directoryOrg(auth, () => chatAudience(auth));
    if (!orgId) throw new Error("The team directory requires a current member in a verified internal chat.");
    return teamDirectory(orgId, input, ctx.abortSignal);
  },
});

const teamsTools = { list_team_members: listRoom, teams_channel_settings: roomSettings };
const directoryTools = { list_team_members: listMembers };

export default defineDynamic(async ctx => {
  if (ctx.session.auth.current?.authenticator === "waka-teams") {
    return interactiveTeamsRoom(ctx.session.auth) && (await turnChatAudience(ctx)).teamAllowed ? teamsTools : null;
  }
  const orgId = await directoryOrg(ctx.session.auth, () => turnChatAudience(ctx));
  return orgId ? directoryTools : null;
});
