import { db, normalizeMcpServerName, tables } from "@waka/db";
import { billingEnabled } from "@waka/db/credits";
import { eq } from "drizzle-orm";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { localizedMemberTemplates } from "../../lib/api/automation-templates-api";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { creditRequestCoolingDown, requestCredits } from "../../lib/api/credit-request";
import { disabledManagedSkills, managedSkillNames, toggleManagedSkill } from "../../lib/api/managed-skills";
import { readModelSettings, saveModelSettings } from "../../lib/api/model-settings";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { routineTitle, routinesView } from "../../lib/api/proactive-routines";
import { setCoverOutOfOffice } from "../../lib/api/team-settings";
import { emailSenderFromEnv } from "../../lib/email";
import { INVITE_BATCH_MAX, normalizeInviteBatch } from "../../lib/invite-emails";
import { isLocale, LOCALE_LABELS, LOCALES, type Locale } from "../../lib/locale";
import { isAllowedModelId, modelDisplayName, resolveStoredModelId } from "../../lib/model-catalog";
import { teamAdminRecipients } from "../../lib/notification-emails";
import { ROUTINE_KINDS, setRoutinePaused } from "../../lib/proactive-updates";
import { saveSlackChannelPolicies } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { slackReplyCopy } from "../../lib/slack-reply-copy";
import { normalizeTeamPatch, TEAM_NAME_MAX } from "../../lib/team-settings";
import { chatAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { claimReview, reviewedApproval } from "../lib/reviewed-change";
import { SETTINGS_LABELS, settingsPrompt } from "../lib/settings-approval-copy";
import { slackThreadTarget } from "../lib/slack-auth";
import { parseToolInput, type MemberAuth } from "../lib/tool-support";
import { settingsActor, settingsChat } from "../lib/verified-chat";

/** Every action, with the fields it takes. One flat schema keeps the tool small; model providers reject a union at its root. */
const FIELDS = {
  get_settings: [], list_templates: [], test_mcp_server: ["server"], request_credits: [],
  update_org: ["name", "locale", "timeZone", "defaultModel", "coverOutOfOffice"], toggle_managed_skill: ["skill", "enabled"],
  toggle_system_routine: ["routine", "enabled"],
  manage_mcp_server: ["server", "newName", "enabled"], invite_members: ["emails"], reply_without_mention: ["enabled", "allChannels"],
  get_teams_settings: [], set_teams_channel_model: ["channel", "teamsTeam", "defaultModel"], set_teams_access: ["emails", "teamsAccess"],
} as const;
type Action = keyof typeof FIELDS;
const READS = new Set<Action>(["get_settings", "list_templates", "test_mcp_server", "get_teams_settings"]);

const inputSchema = z.object({
  action: z.enum(Object.keys(FIELDS) as [Action, ...Action[]]),
  name: z.string().optional().describe("update_org: new team name."),
  locale: z.enum(LOCALES).nullable().optional().describe("update_org: reply language. Null answers in the language of each message."),
  timeZone: z.string().nullable().optional().describe("update_org: IANA name."),
  defaultModel: z.string().nullable().optional().describe("update_org, set_teams_channel_model: a model id from get_settings. Null restores the default."),
  coverOutOfOffice: z.boolean().optional().describe("update_org: whether Waka answers factual questions in Slack for teammates who are away."),
  routine: z.enum(ROUTINE_KINDS).optional().describe("toggle_system_routine: heartbeat checks for stuck work, workflow_discovery looks for repeated work."),
  skill: z.string().optional().describe("toggle_managed_skill: exact name from get_settings."),
  server: z.string().optional().describe("test_mcp_server, manage_mcp_server: exact current name."),
  newName: z.string().optional().describe("manage_mcp_server: rename it."),
  enabled: z.boolean().optional().describe("toggle_managed_skill, toggle_system_routine, manage_mcp_server, reply_without_mention: on or off."),
  allChannels: z.boolean().optional().describe("reply_without_mention: true for every internal Slack channel. Omit for this channel only."),
  emails: z.array(z.string()).min(1).max(INVITE_BATCH_MAX).optional().describe("invite_members: everyone joins as a member. set_teams_access: the people to change."),
  channel: z.string().optional().describe("set_teams_channel_model: channel name."),
  teamsTeam: z.string().optional().describe("set_teams_channel_model: the channel's Teams team, when several have that channel."),
  teamsAccess: z.enum(["allow", "block"]).nullable().optional().describe("set_teams_access: once anyone is allowed, only allowed people and admins can use Waka in Teams. Neither list affects admins. Null removes them from both lists."),
  language: z.enum(LOCALES).optional().describe("Language the person is writing in."),
}).strict();
export type Input = z.infer<typeof inputSchema>;
export type Actor = Awaited<ReturnType<typeof settingsActor>>;

function parse(value: unknown): Input {
  const input = parseToolInput(inputSchema, value);
  const allowed: readonly string[] = [...FIELDS[input.action], "action", "language"];
  const extra = Object.keys(input).filter(key => !allowed.includes(key));
  if (extra.length) throw new Error(`${input.action} does not take ${extra.join(", ")}.`);
  return input;
}

function requireAdmin(actor: Actor) {
  if (!isOrgAdminRole(actor.role)) throw new Error("Only a team admin can do this. Ask an admin. Nothing changed.");
}

// The MCP client takes about half a second to load. Loaded with this file, it would delay the first turn on every new server.
const mcpServers = () => import("../../lib/api/mcp-servers");
const teamsChanges = () => import("../lib/teams-settings-changes");

async function models(actor: Actor) {
  const settings = await readModelSettings(actor);
  if (!settings) throw new Error("A current team member is required.");
  return settings;
}

async function findServer(actor: Actor, name: string | undefined) {
  if (!name) throw new Error("Name the MCP server.");
  const { servers } = await (await mcpServers()).listMcpServerViews(actor);
  const server = servers.find(item => item.name === name);
  if (!server) throw new Error(`No MCP server named "${name}". Check get_settings for the exact name.`);
  return { server, servers };
}

async function team(actor: Actor) {
  const org = await db.query.organization.findFirst({ where: { id: actor.organizationId }, columns: { name: true, replyLanguage: true, timeZone: true, coverOutOfOffice: true } });
  if (!org) throw new Error("The team was not found.");
  return { ...org, replyLanguage: isLocale(org.replyLanguage) ? org.replyLanguage : null };
}

async function readSettings(actor: Actor) {
  const [{ name, replyLanguage, timeZone, coverOutOfOffice }, model, memberCount, disabled, { servers }, routines] = await Promise.all([
    team(actor), models(actor), db.$count(tables.member, eq(tables.member.organizationId, actor.organizationId)),
    disabledManagedSkills(workspaceBlobStore().objects(), actor.organizationId), mcpServers().then(({ listMcpServerViews }) => listMcpServerViews(actor)),
    routinesView(actor, "en"),
  ]);
  return {
    name, locale: replyLanguage, timeZone, memberCount, isAdmin: isOrgAdminRole(actor.role), coverOutOfOffice,
    systemRoutines: routines?.items.map(({ kind, title, status, pauseReason, nextEligibleAt }) => ({ routine: kind, title, enabled: status === "active", pauseReason, nextCheck: nextEligibleAt })) ?? [],
    ...(model.multiModelEnabled ? {
      defaultModel: model.workspaceDefaultModel, deploymentDefaultModel: model.deployment.workspace,
      availableModels: model.catalog.map(({ id, name }) => ({ id, name })),
    } : { modelChoiceAvailable: false }),
    managedSkills: managedSkillNames.map(skill => ({ name: skill, enabled: !disabled.includes(skill) })),
    // Pick fields by name. A server's URL, header names and icon addresses can reveal credentials.
    mcpServers: servers.map(server => ({
      name: server.name, enabled: server.enabled, auth: server.auth.type,
      ...(server.auth.type === "oauth" && { authorized: server.auth.authorized === true }),
    })),
  };
}

async function testServer(actor: Actor, input: Input) {
  requireAdmin(actor);
  const { server } = await findServer(actor, input.server);
  const tested = await (await mcpServers()).testMcpServer(actor, { id: server.id, manual: true });
  if (!tested.ok) throw new Error(`The connection could not be tested (${tested.error}).`);
  const { result } = tested;
  // The admin page also shows what the server answered. That text can echo a key, so chat gets only the reason code.
  if (!result.ok) return { ok: false, server: server.name, error: result.error, ...(result.status !== undefined && { httpStatus: result.status }) };
  return { ok: true, server: server.name, toolCount: result.tools.length, tools: result.tools.slice(0, 50).map(tool => tool.name) };
}

type Labels = typeof SETTINGS_LABELS["en"];
export type Change = {
  heading: Parameters<typeof settingsPrompt>[0];
  lines: (labels: Labels, locale: Locale) => Parameters<typeof settingsPrompt>[1];
  /** The current state and the change. Execution plans again and refuses when this differs from what was approved. */
  pin: unknown[];
  apply: () => Promise<Record<string, unknown>>;
};

async function updateOrg(actor: Actor, input: Input): Promise<Change> {
  requireAdmin(actor);
  const current = await team(actor);
  const wanted = normalizeTeamPatch({ name: input.name, replyLanguage: input.locale, timeZone: input.timeZone });
  if (!wanted.ok) {
    throw new Error(wanted.error === "team_name_invalid" ? `The team name must be 1–${TEAM_NAME_MAX} characters.` : "The time zone must be an IANA name such as Europe/Berlin.");
  }
  const { name, replyLanguage, timeZone } = wanted.data;
  const patch = {
    ...(name !== undefined && name !== current.name && { name }),
    ...(replyLanguage !== undefined && replyLanguage !== current.replyLanguage && { replyLanguage }),
    ...(timeZone !== undefined && timeZone !== current.timeZone && { timeZone }),
  };
  const { defaultModel } = input;
  let model: { from: string; to: string; stored: string | null; affected: number } | null = null;
  if (defaultModel !== undefined) {
    const { multiModelEnabled, workspaceDefaultModel, deployment } = await models(actor);
    if (!multiModelEnabled) throw new Error("This deployment uses a single model.");
    if (defaultModel !== null && !isAllowedModelId(defaultModel, process.env)) throw new Error("That model is not available. Use an id from get_settings.");
    if (defaultModel !== workspaceDefaultModel) {
      const members = await db.query.member.findMany({ where: { organizationId: actor.organizationId }, columns: { defaultModel: true } });
      model = {
        from: workspaceDefaultModel ?? deployment.workspace, to: defaultModel ?? deployment.workspace, stored: defaultModel,
        affected: members.filter(member => !resolveStoredModelId(member.defaultModel, process.env)).length,
      };
    }
  }
  const changesProfile = Object.keys(patch).length > 0;
  const cover = input.coverOutOfOffice === current.coverOutOfOffice ? undefined : input.coverOutOfOffice;
  if (!changesProfile && !model && cover === undefined) throw new Error("Pass at least one setting that differs from the current one. Nothing changed.");
  return {
    heading: "team",
    lines: labels => [
      ...(patch.name !== undefined ? [{ label: labels.teamName, from: current.name, to: patch.name }] : []),
      ...(patch.replyLanguage !== undefined ? [{ label: labels.replyLanguage,
        from: current.replyLanguage ? LOCALE_LABELS[current.replyLanguage] : labels.sameAsMessage,
        to: patch.replyLanguage ? LOCALE_LABELS[patch.replyLanguage] : labels.sameAsMessage }] : []),
      ...(patch.timeZone !== undefined ? [{ label: labels.timeZone, from: current.timeZone ?? labels.notSet, to: patch.timeZone ?? labels.notSet }] : []),
      ...(model ? [
        { label: labels.defaultModel, from: modelDisplayName(model.from), to: modelDisplayName(model.to) },
        { label: labels.affected, to: String(model.affected) },
      ] : []),
      ...(cover !== undefined ? [{ label: labels.coverOutOfOffice, from: cover ? labels.off : labels.on, to: cover ? labels.on : labels.off }] : []),
    ],
    pin: [current, patch, model, cover],
    async apply() {
      if (changesProfile) {
        // Better Auth is heavy and only this change and invitations need it.
        const { updateTeamProfile } = await import("../../lib/api/team-api");
        await updateTeamProfile(actor, patch);
      }
      if (cover !== undefined) await setCoverOutOfOffice(actor, cover);
      if (model) {
        const saved = await saveModelSettings(actor, { workspaceDefaultModel: model.stored });
        if (!saved.ok) throw new Error(`The default model was not changed (${saved.error}).${changesProfile || cover !== undefined ? " The other settings were saved." : ""}`);
      }
      const { name, locale, timeZone, coverOutOfOffice, ...rest } = await readSettings(actor);
      return { name, locale, timeZone, coverOutOfOffice, ...("defaultModel" in rest && { defaultModel: rest.defaultModel }) };
    },
  };
}

async function toggleSkill(actor: Actor, { skill, enabled }: Input): Promise<Change> {
  requireAdmin(actor);
  if (!skill || enabled === undefined) throw new Error("Pass the skill's exact name and whether it should be on.");
  if (!managedSkillNames.includes(skill)) throw new Error(`"${skill}" is not a built-in managed skill. Team skills are changed on the Skills page.`);
  const objects = workspaceBlobStore().objects();
  const isOn = !(await disabledManagedSkills(objects, actor.organizationId)).includes(skill);
  if (isOn === enabled) throw new Error(`"${skill}" is already ${enabled ? "on" : "off"}. Nothing changed.`);
  return {
    heading: enabled ? "skillOn" : "skillOff", lines: () => [{ to: skill }], pin: [skill, isOn, enabled],
    async apply() {
      if (!await toggleManagedSkill(actor, objects, skill, enabled)) throw new Error("The skill was not changed because someone else was changing skills. Try again.");
      return { skill, enabled };
    },
  };
}

async function toggleRoutine(actor: Actor, { routine, enabled }: Input): Promise<Change> {
  requireAdmin(actor);
  if (!routine || enabled === undefined) throw new Error("Pass the routine and whether it should be on.");
  const current = (await routinesView(actor, "en"))?.items.find(item => item.kind === routine);
  if (!current) throw new Error("The team was not found.");
  if ((current.status === "active") === enabled) throw new Error(`${current.title} is already ${enabled ? "on" : "off"}. Nothing changed.`);
  return {
    heading: "team",
    lines: (labels, locale) => [{ label: routineTitle(routine, locale), from: enabled ? labels.off : labels.on, to: enabled ? labels.on : labels.off }],
    pin: [routine, current.status, current.pauseReason, enabled],
    async apply() {
      if (!await setRoutinePaused({ ...actor, kind: routine, paused: !enabled })) throw new Error("The routine was not changed because someone else just changed it. Try again.");
      return { routine, enabled };
    },
  };
}

async function changeServer(actor: Actor, input: Input): Promise<Change> {
  requireAdmin(actor);
  const { server, servers } = await findServer(actor, input.server);
  const name = input.newName === undefined ? server.name : normalizeMcpServerName(input.newName);
  if (!name) throw new Error("The new name must be 1–40 characters without control characters.");
  const enabled = input.enabled ?? server.enabled;
  if (name === server.name && enabled === server.enabled) throw new Error("Pass a new name or a different on/off state. Nothing changed.");
  if (servers.some(item => item.id !== server.id && item.name === name)) throw new Error(`The name "${name}" is already taken.`);
  if (enabled && !server.enabled && server.allowExternalChannels) {
    throw new Error("This server is also open to external Slack channels, so turning it on is done on its page in Integrations.");
  }
  return {
    heading: "mcp",
    lines: labels => [
      name === server.name ? { label: labels.name, to: name } : { label: labels.name, from: server.name, to: name },
      ...(enabled === server.enabled ? [] : [{ label: labels.status, from: server.enabled ? labels.on : labels.off, to: enabled ? labels.on : labels.off }]),
    ],
    pin: [server.id, server.name, server.enabled, server.allowExternalChannels, name, enabled],
    async apply() {
      const saved = await (await mcpServers()).editMcpServer(actor, server.id, { ...(name !== server.name && { name }), ...(enabled !== server.enabled && { enabled }) });
      if (!saved.ok) throw new Error(`The MCP server was not changed (${saved.error}).`);
      return { server: saved.server.name, enabled: saved.server.enabled };
    },
  };
}

async function inviteMembers(actor: Actor, input: Input): Promise<Change> {
  requireAdmin(actor);
  const batch = normalizeInviteBatch(input.emails);
  if (!batch.ok) throw new Error(`Pass 1–${INVITE_BATCH_MAX} valid email addresses.`);
  const { emails } = batch;
  const { name } = await team(actor);
  return {
    heading: "invite",
    lines: labels => [{ label: labels.team, to: name }, { label: labels.role, to: labels.member }, ...emails.map(item => ({ item }))],
    pin: [name, "member", emails],
    async apply() {
      const { batchInviteMembers } = await import("../../lib/api/team-api");
      const sent = await batchInviteMembers(actor, { emails, role: "member" }, null);
      if (!sent.ok) throw new Error(`Nobody was invited (${sent.error}).`);
      return {
        invited: sent.results.filter(item => !item.error).map(item => item.email),
        failed: sent.results.flatMap(({ email, error }) => error ? [{ email, reason: error.code ?? "request_failed" }] : []),
        ...(!await emailSenderFromEnv() && { note: "This deployment does not send email. An admin has to copy each invitation link from the Members page." }),
      };
    },
  };
}

const CREDIT_FAILURES = {
  rate_limited: "This person already asked in the last 10 minutes. Try again later.",
  email_unavailable: "This deployment does not send email. Ask an admin directly.",
  no_admin_email: "No team admin has a verified email address. Ask an admin directly.",
  email_failed: "The email could not be sent. Nobody was asked.",
};

async function askForCredits(actor: Actor): Promise<Change> {
  if (!billingEnabled()) throw new Error("This workspace does not use credits.");
  if (creditRequestCoolingDown(actor)) throw new Error(CREDIT_FAILURES.rate_limited);
  const admins = (await teamAdminRecipients(actor.organizationId))?.recipients.map(admin => admin.name.trim() || admin.email) ?? [];
  if (!admins.length) throw new Error(CREDIT_FAILURES.no_admin_email);
  return {
    heading: "credits", lines: labels => [{ label: labels.emails, to: admins.join(", ") }], pin: [admins],
    async apply() {
      const sent = await requestCredits(actor);
      if (!sent.ok) throw new Error(CREDIT_FAILURES[sent.error]);
      return { asked: sent.admins };
    },
  };
}

/** Whether Waka answers new posts without an @mention, changed from inside the channel. It never names other channels here. */
async function replyWithoutMention(actor: Actor, { enabled, allChannels = false }: Input, auth: MemberAuth): Promise<Change> {
  const { slackThreadId, slackTeamId } = auth.current?.attributes ?? {};
  const channelId = typeof slackThreadId === "string" ? slackThreadTarget(slackThreadId).channelId : "";
  if (!/^[CG]/.test(channelId)) throw new Error("This action works inside an internal Slack channel. In a direct chat, use update_slack_channel_settings.");
  requireAdmin(actor);
  if (enabled === undefined) throw new Error("Pass whether replies without an @mention should be on.");
  if (!allChannels && (await chatAudience(auth)).isGroupDm) {
    throw new Error("A group direct message always needs an @mention. This works in channels only. Nothing changed.");
  }
  const connection = await slackConnectionForTeam(typeof slackTeamId === "string" ? slackTeamId : undefined, true);
  if (connection?.organizationId !== actor.organizationId) throw new Error("Slack is not connected for this team.");
  const policies = await db.query.slackChannelPolicy.findMany({
    where: { organizationId: actor.organizationId, slackTeamId: connection.slackTeamId }, columns: { slackChannelId: true, replyWithoutMention: true },
  });
  const all = connection.replyWithoutMention;
  const own = policies.find(policy => policy.slackChannelId === channelId)?.replyWithoutMention ?? null;
  const from = allChannels ? all : own ?? all;
  const keepsOwn = allChannels && own !== null && own !== enabled;
  const stays = `This channel has its own setting, ${own ? "on" : "off"}, which stays. Say so and offer to change this channel too.`;
  if (from === enabled) throw new Error("That is already the setting. Nothing changed." + (keepsOwn ? " " + stays : ""));
  const exceptions = policies.filter(policy => policy.replyWithoutMention !== null && policy.replyWithoutMention !== enabled).length;
  return {
    heading: "team",
    lines: (labels, locale) => {
      const reply = slackReplyCopy[locale];
      return [
        { label: allChannels ? reply.allTitle : reply.thisChannel, from: from ? labels.on : labels.off, to: enabled ? labels.on : labels.off },
        ...(enabled ? [allChannels ? reply.allNote : reply.cost] : []),
        ...(allChannels && exceptions ? [{ label: reply.keepOwn, to: String(exceptions) }] : []),
        ...(keepsOwn ? [{ label: reply.thisKeepsOwn, to: own ? reply.replies : reply.needsMention }] : []),
      ];
    },
    pin: [connection.id, allChannels ? "all" : channelId, all, own, enabled],
    async apply() {
      const saved = await saveSlackChannelPolicies(actor.organizationId, actor.userId, {
        slackTeamId: connection.slackTeamId, connectionId: connection.id,
        ...(allChannels ? { replyWithoutMention: enabled } : { updates: [{ channelId, replyWithoutMention: enabled }] }),
      }, "agent");
      if (!saved) throw new Error("Slack was disconnected. Nothing changed.");
      return { scope: allChannels ? "all internal channels" : "this channel", enabled, ...(keepsOwn && { note: stays }) };
    },
  };
}

async function plan(actor: Actor, input: Input, auth: MemberAuth): Promise<Change> {
  switch (input.action) {
    case "update_org": return updateOrg(actor, input);
    case "toggle_managed_skill": return toggleSkill(actor, input);
    case "toggle_system_routine": return toggleRoutine(actor, input);
    case "manage_mcp_server": return changeServer(actor, input);
    case "invite_members": return inviteMembers(actor, input);
    case "set_teams_channel_model": requireAdmin(actor); return (await teamsChanges()).changeTeamsModel(actor, input);
    case "set_teams_access": requireAdmin(actor); return (await teamsChanges()).changeTeamsAccess(actor, input);
    case "request_credits": return askForCredits(actor);
    case "reply_without_mention": return replyWithoutMention(actor, input, auth);
    default: throw new Error("This action changes nothing.");
  }
}

const pinned = (input: Input, change: Change) => JSON.stringify([input.action, ...change.pin]);

export const workspaceSettings = defineTool({
  description: "Read or change the team's settings. Anyone: get_settings (name, language, time zone, default model, member count, managed skills, MCP servers, out-of-office cover, system routines), list_templates (automation ideas), request_credits (emails the admins). " +
    "Admins: test_mcp_server, update_org, toggle_managed_skill, toggle_system_routine (turn on, pause or resume Waka's own checks), manage_mcp_server (rename or turn an existing server on or off), invite_members (as members only), reply_without_mention (in a Slack channel: answer new posts here, or in all internal channels, without an @mention), get_teams_settings (Microsoft Teams channels, their models, who may use Waka there), set_teams_channel_model, set_teams_access. " +
    "Change something only when explicitly asked; the requester confirms every change. Adding servers or keys, admin roles, removing members, billing and deletion happen in the web console.",
  inputSchema,
  availableInSubagents: false,
  approval: reviewedApproval("workspace-settings-target", async (toolInput, { session }) => {
    const input = parse(toolInput);
    if (READS.has(input.action)) return null;
    const actor = await settingsActor(session.auth);
    const change = await plan(actor, input, session.auth);
    const locale = input.language ?? await memberLocale(actor.userId);
    return { actor, pin: pinned(input, change), prompt: settingsPrompt(change.heading, change.lines(SETTINGS_LABELS[locale], locale), locale, session.auth.current!.authenticator) };
  }),
  async execute(value, ctx) {
    const input = parse(value);
    const actor = await settingsActor(ctx.session.auth);
    if (input.action === "get_settings") return readSettings(actor);
    if (input.action === "test_mcp_server") return testServer(actor, input);
    if (input.action === "get_teams_settings") {
      requireAdmin(actor);
      return (await teamsChanges()).teamsSettings(actor);
    }
    if (input.action === "list_templates") {
      const templates = await localizedMemberTemplates(actor, input.language ?? await memberLocale(actor.userId));
      return { templates: templates.map(({ id, title, summary, scope, suggestedCadence, installed, missingTools }) =>
        ({ id, title, summary, scope, suggestedCadence, installed, missingTools })) };
    }
    const requireSamePlan = await claimReview("workspace-settings-target", actor, ctx);
    const change = await plan(actor, input, ctx.session.auth);
    requireSamePlan(pinned(input, change));
    return { ok: true, ...await change.apply() };
  },
});

export default defineDynamic(async ctx => {
  const chat = await settingsChat(ctx.session.auth, () => turnChatAudience(ctx));
  return chat ? { workspace_settings: workspaceSettings } : null;
});
