import { hasMemoryStorage } from "../../lib/api/blob-runtime";
import { mcpServerPath, mcpServersByReadiness } from "../../lib/mcp-oauth-lock";
import { chatLink } from "../../lib/org-link";
import { oomolTeamConfigFromEnv } from "@waka/connector-client";
import { billingEnabled, db, departmentReader, readyCustomApis, isCurrentImessageLink, isCurrentWhatsappLink, readImessageSettings, readWhatsappSettings, whatsappLinkedMemberOf } from "@waka/db";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { isPlaceholderEmail, isTeamPlaceholderEmail, isTeamsPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { slackConfigured } from "../../lib/chat-apps";
import { chatConnectionAccounts, departmentAccountsAllowed } from "./connector-accounts";
import { readTeamsSettings, teamsEnabled } from "../../lib/teams-config";
import { chatAudience, interactiveSlackRoom, personalCustomToolsMember } from "./chat-audience";
import { telegramBotToken } from "../../lib/telegram-bot";
import { reminderChatOf } from "./identity";
import { memoryGrant, type MemorySlot } from "./memory-scope";
import { availableSkills } from "./skill-command";
import { requireMember, type MemberAuth } from "./tool-support";

async function snapshot<T>(read: () => Promise<T>) {
  try {
    return { status: "ok" as const, ...await read() };
  } catch {
    return { status: "unavailable" as const };
  }
}

type TeamAdminSummary = { name: string; email?: string };

/** Current workspace admins (name + visible email), excluding Slack placeholder accounts. */
export async function teamAdminsForOrg(orgId: string): Promise<TeamAdminSummary[]> {
  const rows = await db.query.member.findMany({
    where: { organizationId: orgId, role: "admin" },
    orderBy: { createdAt: "asc", id: "asc" },
    columns: {},
    with: { user: { columns: { name: true, email: true } } },
  });
  return rows
    .filter((row) => !isTeamPlaceholderEmail(row.user.email))
    .map((row) => (isPlaceholderEmail(row.user.email)
      ? { name: row.user.name }
      : { name: row.user.name, email: row.user.email }));
}

/** Up to three admin names, for a notice that says whom to ask. Empty when none is known. */
export async function adminNames(orgId: string) {
  return namesOf(await teamAdminsForOrg(orgId));
}

export function namesOf(admins: { name: string }[]) {
  const names = admins.map(admin => admin.name.replace(/[<>\s]+/g, " ").trim()).filter(Boolean);
  return names.slice(0, 3).join(", ") + (names.length > 3 ? ", …" : "");
}

export async function runtimeCapabilities(auth: MemberAuth, signal: AbortSignal) {
  const scope = await requireMember(auth);
  const { orgId, userId } = scope;
  const chat = reminderChatOf(auth.current);
  const teams = auth.current?.authenticator === "waka-teams";
  const attrs = auth.current?.attributes;
  const canSendFiles = !teams || !attrs?.teamsExternalFingerprint;
  // Recheck the Teams roster on every call. A guest may have joined since the turn started.
  const room = await chatAudience(auth, teams ? undefined : signal);
  let { audience } = room;
  if (!chat && !attrs?.webAudience) audience = "unknown";
  if (chat?.platform === "whatsapp") {
    const waUserId = auth.current?.attributes.waUserId;
    const linked = typeof waUserId === "string" && await whatsappLinkedMemberOf(waUserId).catch(() => null);
    if (!linked || linked.memberId !== scope.memberId || linked.organizationId !== orgId || linked.userId !== userId) audience = "unknown";
  }
  const channel = chat?.platform ?? (attrs?.webAudience ? "web" : "unknown");
  if (audience === "unknown" || audience === "external") {
    const hidden = { status: "hidden" as const, reason: audience === "external" ? "external_room" : "audience_unverified" };
    return {
      channel, audience, accountStatus: "hidden", memberRole: "hidden", teamAdmins: hidden, chatApps: hidden,
      connectors: hidden, mcpServers: hidden, customApis: hidden, skills: hidden, memory: hidden,
    };
  }

  if (!scope.memberId || !userId) throw new Error("A current workspace member is required.");
  const member = await db.query.member.findFirst({
    where: { id: scope.memberId, organizationId: orgId, userId },
    columns: { role: true },
    with: {
      user: { columns: { email: true } },
      telegramBinding: { columns: { boundAt: true } },
      whatsappBinding: { columns: { waUserId: true, teamNumber: true } },
      imessageBinding: { columns: { handle: true, line: true } },
    },
  });
  if (!member) throw new Error("A current workspace member is required.");
  const memberRole = isOrgAdminRole(member.role) ? "admin" as const : "member" as const;
  const channelOnly = isTeamPlaceholderEmail(member.user.email);
  const teamsOnly = isTeamsPlaceholderEmail(member.user.email);
  // A shared goal can use the owner's own accounts in the owner's turns, never those shared with the owner.
  const webOwner = !!attrs?.webAudience && !attrs.webParticipant;
  const personal = (audience === "direct" || interactiveSlackRoom(auth, room) || webOwner) && !teamsOnly;
  const teamsAvailable = !!readTeamsSettings() && await teamsEnabled(orgId);
  const connectorConfigured = !!oomolTeamConfigFromEnv(process.env);
  const imessageSettings = readImessageSettings();
  const personalCustomOwner = await personalCustomToolsMember(auth, room);
  const [connectors, mcpServers, customApis, skills, memory, teamAdmins, slackConnection] = await Promise.all([
    !connectorConfigured ? { status: "unavailable" as const, reason: "not_configured" } : snapshot(async () => {
      const accounts = (await chatConnectionAccounts(orgId, personal ? userId : null, room.personalAccountsOnly, undefined, false, departmentAccountsAllowed(auth, audience)))
        .filter(account => !webOwner || account.scope === "team" || account.isOwner);
      return { accounts: accounts.map(({ provider, label, scope, status, sharedBy, accessScope, isOwner }) => ({ provider, ...(scope === "team" || audience === "direct" ? { name: label } : {}), scope, status, ...(sharedBy && { sharedBy }), ...(departmentReader({ accessScope, isOwner }) && { readOnly: true }) })) };
    }),
    snapshot(async () => {
      const { ready, waiting } = await mcpServersByReadiness(orgId, personalCustomOwner ? { ownerMemberId: personalCustomOwner } : undefined);
      const teamWaiting = waiting.filter(({ ownerMemberId }) => !ownerMemberId);
      const personalWaiting = waiting.filter(({ ownerMemberId }) => Boolean(ownerMemberId));
      return {
        names: ready.map(({ name }) => name),
        ...(ready.some(({ ownerMemberId }) => Boolean(ownerMemberId)) && {
          personalNames: ready.filter(({ ownerMemberId }) => Boolean(ownerMemberId)).map(({ name }) => name),
        }),
        ...(teamWaiting.length && { needAdminSignIn: teamWaiting.map(({ id, name, pluginInstallationId }) => ({ name, url: chatLink(mcpServerPath(id, pluginInstallationId), orgId, auth.current?.authenticator) })) }),
        ...(personalWaiting.length && { needPersonalSignIn: personalWaiting.map(({ id, name }) => ({ name, url: chatLink(mcpServerPath(id), orgId, auth.current?.authenticator) })) }),
      };
    }),
    snapshot(async () => {
      const rows = room.personalAccountsOnly ? [] : await readyCustomApis(orgId, false, personalCustomOwner ? { ownerMemberId: personalCustomOwner } : undefined);
      return {
        names: rows.map(api => api.name),
        ...(rows.some(({ ownerMemberId }) => Boolean(ownerMemberId)) && {
          personalNames: rows.filter(({ ownerMemberId }) => Boolean(ownerMemberId)).map(api => api.name),
        }),
      };
    }),
    snapshot(() => availableSkills(orgId)),
    snapshot(async () => {
      const slots: MemorySlot[] = ["organization", "personal", "channel", "task"];
      const grants = await Promise.all(slots.map(slot => memoryGrant(slot, auth, signal)));
      const readable = slots.filter((_, index) => grants[index]);
      const writable = slots.filter((_, index) => grants[index]?.writable);
      const personalUnavailable = readable.includes("personal") ? undefined
        : !hasMemoryStorage() ? "storage_not_configured" : channelOnly ? "requires_link" : audience !== "direct" ? "private_chat_required" : "not_available";
      return { readable, writable, personalUnavailable };
    }),
    teamAdminsForOrg(orgId),
    db.query.slackConnection.findFirst({
      where: { organizationId: orgId },
      columns: { slackTeamName: true },
    }).then((row) => row ?? null),
  ]);
  const whatsappDisplayNumber = readWhatsappSettings()?.displayNumber ?? null;
  const whatsappLinked = isCurrentWhatsappLink(member.whatsappBinding, whatsappDisplayNumber);
  return {
    channel, audience, chatType: chat?.chatType, accountStatus: teamsOnly ? "teams_only_unlinked" : channelOnly ? "slack_only_unlinked" : "linked_member",
    memberRole, teamAdmins,
    chatApps: {
      ...(teamsAvailable && { teams: {
        configured: true,
        connected: !!await db.query.teamsConnection.findFirst({ where: { organizationId: orgId }, columns: { id: true } }),
      } }),
      slack: {
        configured: slackConfigured(),
        connected: Boolean(slackConnection),
        ...(slackConnection ? { workspaceName: slackConnection.slackTeamName } : {}),
      },
      telegram: {
        configured: Boolean(telegramBotToken()),
        ...(audience === "direct" && { linked: Boolean(member.telegramBinding?.boundAt) }),
      },
      whatsapp: {
        configured: Boolean(whatsappDisplayNumber),
        ...(audience === "direct" && { linked: whatsappLinked }),
      },
      imessage: {
        configured: Boolean(imessageSettings),
        ...(audience === "direct" && { linked: isCurrentImessageLink(member.imessageBinding, imessageSettings?.line ?? null) }),
      },
    },
    personalConnectorsVisibility: personal ? "visible" : teamsOnly ? "requires_link" : "dm_only",
    connectors, mcpServers, customApis, skills, memory, scheduledTasks: !!chat && !!userId, docs: !!userId,
    files: { send: canSendFiles, webComposerAcceptsAttachments: true }, billing: billingEnabled(),
    aisa: !!process.env.AISA_API_KEY?.trim(),
  };
}
