import { createHash } from "node:crypto";
import { customApiOverrides, db, normalizeMcpServerName, tables } from "@waka/db";
import { billingEnabled } from "@waka/db/credits";
import { eq } from "drizzle-orm";
import { defineDynamic, defineTool, type ToolContext } from "eve/tools";
import { z } from "zod";

import { localizedMemberTemplates } from "../../lib/api/automation-templates-api";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { creditRequestCoolingDown, requestCredits } from "../../lib/api/credit-request";
import { draftSchema, editCustomApi } from "../../lib/api/custom-api-config";
import { changeMethods, methodPermission } from "../../lib/api/custom-api-permissions";
import { defaultApiMode } from "../../lib/custom-api";
import { externalChannelsOffered } from "../../lib/teams-config";
import { agentDimensions } from "../lib/product-events";
import { disabledManagedSkills, managedSkillNames, toggleManagedSkill } from "../../lib/api/managed-skills";
import { readModelSettings, saveModelSettings } from "../../lib/api/model-settings";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { routineTitle, routinesView } from "../../lib/api/proactive-routines";
import { listSkillsForOrg, setSkillEnabledForOrg } from "../../lib/api/skills-api";
import { setCoverOutOfOffice } from "../../lib/api/team-settings";
import { emailSenderFromEnv } from "../../lib/email";
import { INVITE_BATCH_MAX, normalizeInviteBatch } from "../../lib/invite-emails";
import { isLocale, LOCALE_LABELS, LOCALES, type Locale } from "../../lib/locale";
import { isAllowedModelId, modelDisplayName, resolveStoredModelId } from "../../lib/model-catalog";
import { usesModelEndpoint } from "../../lib/model-endpoint";
import { teamAdminRecipients } from "../../lib/notification-emails";
import { ROUTINE_KINDS, setRoutinePaused } from "../../lib/proactive-updates";
import { saveSlackChannelPolicies } from "../../lib/slack-channel-policy";
import { saveSlackTeamAccounts, slackConnectionForTeam } from "../../lib/slack-connection";
import { slackReplyCopy } from "../../lib/slack-reply-copy";
import { DEFAULT_WAKA_NAME, normalizeTeamPatch, TEAM_LOGO_MAX_CHARS, TEAM_NAME_MAX, WAKA_NAME_MAX } from "../../lib/team-settings";
import { turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { claimReview, reviewedApproval } from "../lib/reviewed-change";
import { SETTINGS_LABELS, settingsPrompt } from "../lib/settings-approval-copy";
import { slackThreadTarget } from "../lib/slack-auth";
import { parseToolInput } from "../lib/tool-support";
import { settingsActor, verifiedChat } from "../lib/verified-chat";
import { resolveChatFile, workspaceUpload } from "../lib/whatsapp-files";
import { workspaceDirectory } from "../lib/workspace";

/** Every action, with the fields it takes. One flat schema keeps the tool small; model providers reject a union at its root. */
const FIELDS = {
  disconnect_chat_app: ["app"], get_settings: [], list_templates: [], test_mcp_server: ["server"], request_credits: [],
  update_org: ["name", "wakaName", "logo", "locale", "timeZone", "defaultModel", "coverOutOfOffice"], toggle_managed_skill: ["skill", "enabled"], toggle_team_skill: ["skill", "enabled"],
  toggle_system_routine: ["routine", "enabled"],
  manage_mcp_server: ["server", "newName", "enabled", "closeExternalAccess", "allowExternalChannels"], manage_custom_api: ["api", "newName", "enabled", "closeExternalAccess", "allowExternalChannels", "permission"],
  invite_members: ["emails"], list_invitations: [], resend_invitations: ["emails"], revoke_invitations: ["emails"], turn_off_invite_link: [],
  update_this_slack_channel: ["defaultModel", "replyWithoutMention", "replyWithoutMentionInAllChannels"], toggle_slack_team_accounts: ["enabled"],
  get_teams_settings: [], set_teams_setting: ["teamsSetting", "enabled"], set_teams_channel_model: ["channel", "teamsTeam", "defaultModel"], set_teams_access: ["emails", "teamsAccess"],
} as const;
type Action = keyof typeof FIELDS;
const READS = new Set<Action>(["get_settings", "list_templates", "test_mcp_server", "list_invitations", "get_teams_settings"]);

const inputSchema = z.object({
  action: z.enum(Object.keys(FIELDS) as [Action, ...Action[]]),
  name: z.string().optional().describe("update_org: new team name."),
  wakaName: z.string().nullable().optional().describe("update_org: what Waka calls itself. Null restores the default."),
  logo: z.string().nullable().optional().describe("update_org: workspace path of the team picture. First make a 128x128 PNG, JPEG or WebP copy in the sandbox. Null removes it."),
  locale: z.enum(LOCALES).nullable().optional().describe("update_org: reply language. Null answers in the language of each message."),
  timeZone: z.string().nullable().optional().describe("update_org: IANA name."),
  defaultModel: z.string().nullable().optional().describe("update_org, update_this_slack_channel, set_teams_channel_model: a model id from get_settings. Null restores the default."),
  coverOutOfOffice: z.boolean().optional().describe("update_org: whether Waka answers factual questions in Slack for teammates who are away."),
  routine: z.enum(ROUTINE_KINDS).optional().describe("toggle_system_routine: heartbeat checks for stuck work, workflow_discovery looks for repeated work."),
  app: z.enum(["whatsapp", "telegram", "imessage", "slack", "teams"]).optional(),
  teamsSetting: z.enum(["allowAutoJoin", "allowExternalConnections", "fileReadEnabled"]).optional(),
  skill: z.string().optional().describe("Exact skill name from get_settings."),
  server: z.string().optional().describe("test_mcp_server, manage_mcp_server: exact current name."),
  api: z.string().optional().describe("manage_custom_api: exact current name."),
  newName: z.string().optional().describe("manage_mcp_server, manage_custom_api: rename it."),
  enabled: z.boolean().optional().describe("toggle_ and manage_ actions: on or off."),
  allowExternalChannels: z.boolean().optional(),
  closeExternalAccess: z.boolean().optional(),
  permission: methodPermission.optional().describe("manage_custom_api: one method. null restores default."),
  replyWithoutMention: z.boolean().optional().describe("update_this_slack_channel: answer new posts here without an @mention."),
  replyWithoutMentionInAllChannels: z.boolean().optional().describe("update_this_slack_channel: the switch for every internal channel. Pass it alone."),
  emails: z.array(z.string()).min(1).max(INVITE_BATCH_MAX).optional().describe("invite_members: everyone joins as a member. resend_invitations, revoke_invitations: invited addresses. set_teams_access: the people to change."),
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
// Better Auth is heavy and only the team's profile and invitations need it.
const teamApi = () => import("../../lib/api/team-api");

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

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

const customApis = async ({ organizationId }: Actor) => (await db.query.customApi.findMany({
  where: { organizationId }, columns: { id: true, name: true, enabled: true, allowExternalChannels: true, credentialsSealed: true, updatedAt: true, allowedMethods: true }, orderBy: { name: "asc" },
})).map(({ credentialsSealed, ...api }) => ({ ...api, connected: !!credentialsSealed }));

/** `logo` is a digest of the picture, which is up to 200 KB. */
async function team(actor: Actor) {
  const org = await db.query.organization.findFirst({
    where: { id: actor.organizationId },
    columns: { name: true, wakaName: true, logo: true, replyLanguage: true, timeZone: true, coverOutOfOffice: true },
  });
  if (!org) throw new Error("The team was not found.");
  return { ...org, logo: org.logo ? digest(org.logo) : null, replyLanguage: isLocale(org.replyLanguage) ? org.replyLanguage : null };
}

async function readSettings(actor: Actor) {
  const [{ name, wakaName, logo, replyLanguage, timeZone, coverOutOfOffice }, model, memberCount, disabled, { servers }, routines, apis, teamSkills] = await Promise.all([
    team(actor), models(actor), db.$count(tables.member, eq(tables.member.organizationId, actor.organizationId)),
    disabledManagedSkills(workspaceBlobStore().objects(), actor.organizationId), mcpServers().then(({ listMcpServerViews }) => listMcpServerViews(actor)),
    routinesView(actor, "en"), customApis(actor), listSkillsForOrg(actor, workspaceBlobStore()),
  ]);
  const external = (item: { allowExternalChannels: boolean }) => item.allowExternalChannels && { openToExternalChannels: true };
  return {
    name, wakaName: wakaName ?? DEFAULT_WAKA_NAME, hasPicture: logo !== null, locale: replyLanguage, timeZone, memberCount, isAdmin: isOrgAdminRole(actor.role), coverOutOfOffice,
    systemRoutines: routines?.items.map(({ kind, title, status, pauseReason, nextEligibleAt }) => ({ routine: kind, title, enabled: status === "active", pauseReason, nextCheck: nextEligibleAt })) ?? [],
    ...(model.multiModelEnabled ? {
      defaultModel: model.workspaceDefaultModel, deploymentDefaultModel: model.deployment.workspace,
      availableModels: model.catalog.map(({ id, name }) => ({ id, name })),
    } : { modelChoiceAvailable: false }),
    teamSkills: teamSkills.map(({ name, enabled }) => ({ name, enabled })),
    managedSkills: managedSkillNames.map(skill => ({ name: skill, enabled: !disabled.includes(skill) })),
    // Pick fields by name. A server's URL, header names and icon addresses can reveal credentials.
    mcpServers: servers.map(server => ({
      name: server.name, enabled: server.enabled, auth: server.auth.type,
      ...(server.auth.type === "oauth" && { authorized: server.auth.authorized === true }), ...external(server),
    })),
    customApis: apis.map(api => ({ name: api.name, enabled: api.enabled, ...external(api) })),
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

type PlanContext = Pick<ToolContext, "session" | "abortSignal" | "getSandbox">;

/** A workspace image in the form the page saves. The page shrinks it in the browser, here the model makes a small copy first. */
async function picture(path: string, ctx: PlanContext) {
  const sandbox = await ctx.getSandbox();
  const file = await resolveChatFile(sandbox, path, await workspaceDirectory(ctx), ctx.abortSignal);
  const { filename, data, mimeType } = await workspaceUpload(sandbox, file, ctx.abortSignal);
  return { filename, logo: `data:${mimeType};base64,${data.toString("base64")}` };
}

const INVALID_PROFILE: Record<string, string> = {
  team_name_invalid: `The team name must be 1–${TEAM_NAME_MAX} characters.`,
  waka_name_invalid: `Waka's name must be at most ${WAKA_NAME_MAX} characters.`,
  logo_invalid: `The team picture must be a PNG, JPEG or WebP file of at most ${Math.floor(TEAM_LOGO_MAX_CHARS / 4 * 3 / 1000) - 1} KB. Make a 128x128 copy in the sandbox and pass its path.`,
  time_zone_invalid: "The time zone must be an IANA name such as Europe/Berlin.",
};

async function updateOrg(actor: Actor, input: Input, ctx: PlanContext): Promise<Change> {
  requireAdmin(actor);
  const current = await team(actor);
  const image = input.logo ? await picture(input.logo, ctx) : null;
  const wanted = normalizeTeamPatch({
    name: input.name, replyLanguage: input.locale, timeZone: input.timeZone, logo: image?.logo ?? input.logo,
    wakaName: input.wakaName?.trim() === DEFAULT_WAKA_NAME ? null : input.wakaName,
  });
  if (!wanted.ok) throw new Error(INVALID_PROFILE[wanted.error]);
  const { name, wakaName, logo, replyLanguage, timeZone } = wanted.data;
  const logoDigest = logo ? digest(logo) : null;
  const patch = {
    ...(name !== undefined && name !== current.name && { name }),
    ...(wakaName !== undefined && wakaName !== current.wakaName && { wakaName }),
    ...(logo !== undefined && logoDigest !== current.logo && { logo }),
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
      ...(patch.wakaName !== undefined ? [{ label: labels.wakaName, from: current.wakaName ?? DEFAULT_WAKA_NAME, to: patch.wakaName ?? DEFAULT_WAKA_NAME }] : []),
      ...(patch.logo !== undefined ? [{ label: labels.picture, from: current.logo ? labels.current : labels.notSet, to: image?.filename ?? labels.notSet }] : []),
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
    pin: [current, { ...patch, ...(patch.logo && { logo: logoDigest }) }, model, cover],
    async apply() {
      if (changesProfile) {
        const { updateTeamProfile } = await teamApi();
        await updateTeamProfile(actor, patch);
      }
      if (cover !== undefined) await setCoverOutOfOffice(actor, cover);
      if (model) {
        const saved = await saveModelSettings(actor, { workspaceDefaultModel: model.stored });
        if (!saved.ok) throw new Error(`The default model was not changed (${saved.error}).${changesProfile || cover !== undefined ? " The other settings were saved." : ""}`);
      }
      const { name, wakaName, hasPicture, locale, timeZone, coverOutOfOffice, ...rest } = await readSettings(actor);
      return { name, wakaName, hasPicture, locale, timeZone, coverOutOfOffice, ...("defaultModel" in rest && { defaultModel: rest.defaultModel }) };
    },
  };
}

async function toggleSkill(actor: Actor, { action, skill, enabled }: Input): Promise<Change> {
  requireAdmin(actor);
  if (!skill || enabled === undefined) throw new Error("Pass the skill's exact name and whether it should be on.");
  if (action === "toggle_team_skill") {
    const blobs = workspaceBlobStore();
    const current = (await listSkillsForOrg(actor, blobs)).find(item => item.name === skill);
    if (!current) throw new Error("No team skill by that name. Check get_settings.");
    if (current.enabled === enabled) throw new Error("This team skill is already in that state.");
    return {
      heading: enabled ? "skillOn" : "skillOff",
      lines: labels => [{ to: skill }, { label: labels.status, from: enabled ? labels.off : labels.on, to: enabled ? labels.on : labels.off }],
      pin: [skill, current.updatedAt, current.enabled, enabled],
      async apply() {
        const result = await setSkillEnabledForOrg(actor, skill, enabled, blobs);
        if (!result.ok || !result.changed) throw new Error("Team skill not changed. Check its current state and available storage.");
        return { skill, enabled };
      },
    };
  }
  if (!managedSkillNames.includes(skill)) throw new Error(`"${skill}" is not a built-in managed skill. For team skills use toggle_team_skill.`);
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

type Integration = { id: string; name: string; enabled: boolean; allowExternalChannels: boolean };
type IntegrationPatch = { name?: string; enabled?: boolean; allowExternalChannels?: boolean };

/** Rename an MCP server or custom API, turn it on or off, or change its external access. */
async function changeIntegration(
  actor: Actor, revision: number,
  heading: "mcp" | "api", item: Integration, all: Integration[], name: string | null | undefined,
  input: Input, save: (patch: IntegrationPatch) => Promise<string | null>,
): Promise<Change> {
  if (!name) throw new Error(`The new name must be 1–${heading === "mcp" ? 40 : 60} characters without control characters.`);
  const enabled = input.enabled ?? item.enabled;
  if (input.closeExternalAccess && input.allowExternalChannels) throw new Error("Specify one external access setting.");
  const external = input.closeExternalAccess ? false : input.allowExternalChannels ?? item.allowExternalChannels;
  const changed = external !== item.allowExternalChannels;
  if (changed && external && !await externalChannelsOffered(actor.organizationId)) throw new Error("External channels are unavailable.");
  if (name === item.name && enabled === item.enabled && !changed) throw new Error("This is already the setting. Nothing changed.");
  // Custom API names are unique regardless of case.
  const key = (value: string) => heading === "api" ? value.toLowerCase() : value;
  if (all.some(other => other.id !== item.id && key(other.name) === key(name))) throw new Error(`The name "${name}" is already taken.`);

  return {
    heading,
    lines: labels => [
      name === item.name ? { label: labels.name, to: name } : { label: labels.name, from: item.name, to: name },
      ...(enabled === item.enabled ? [] : [{ label: labels.status, from: item.enabled ? labels.on : labels.off, to: enabled ? labels.on : labels.off }]),
      ...(changed ? [{ label: labels.externalChannels, from: external ? labels.off : labels.on, to: external ? labels.on : labels.off }] : []),
      ...(external && (changed || enabled && !item.enabled) ? [labels.externalWarning] : []),
    ],
    pin: [item.id, item.name, item.enabled, item.allowExternalChannels, name, enabled, external, revision],
    async apply() {
      const error = await save({ ...(name !== item.name && { name }), ...(enabled !== item.enabled && { enabled }), ...(changed && { allowExternalChannels: external }) });
      if (error) throw new Error(`${heading === "mcp" ? "The MCP server" : "The custom API"} was not changed (${error}).`);
      return { [heading === "mcp" ? "server" : "api"]: name, enabled, ...(changed && { openToExternalChannels: external }) };
    },
  };
}

async function changeServer(actor: Actor, input: Input): Promise<Change> {
  requireAdmin(actor);
  const { server, servers } = await findServer(actor, input.server);
  const name = input.newName === undefined ? server.name : normalizeMcpServerName(input.newName);
  const row = await db.query.mcpServer.findFirst({ where: { id: server.id, organizationId: actor.organizationId }, columns: { updatedAt: true } });
  if (!row) throw new Error("MCP server no longer available.");
  return changeIntegration(actor, row.updatedAt.getTime(), "mcp", server, servers, name, input, async patch => {
    const saved = await (await mcpServers()).editMcpServer(actor, server.id, patch);
    return saved.ok ? null : saved.error;
  });
}

async function changeApi(actor: Actor, input: Input, ctx: PlanContext): Promise<Change> {
  requireAdmin(actor);
  const apis = await customApis(actor);
  const api = apis.find(item => item.name === input.api);
  if (!api) throw new Error(input.api ? `No custom API named "${input.api}". Check get_settings for the exact name.` : "Name the custom API.");
  if (input.newName !== undefined && !api.connected) throw new Error("Its key is not entered yet, so it is renamed on its page in Integrations.");
  const name = input.newName === undefined ? api.name : draftSchema.shape.name.safeParse(input.newName).data;
  if (input.permission) {
    if ([input.enabled, input.newName, input.allowExternalChannels, input.closeExternalAccess].some(v => v !== undefined)) throw new Error("Change method permissions separately.");
    const { actionId, mode } = input.permission;
    if (!api.allowedMethods.includes(actionId)) throw new Error("This API permits only " + api.allowedMethods.join(", "));
    const from = (await customApiOverrides(api.id))[actionId] ?? null;
    if (from === mode) throw new Error("This is already the permission. Nothing changed.");
    const revision = api.updatedAt.getTime();
    return {
      heading: "api",
      lines: (labels, locale) => {
        const text = {
          en: { auto: "Auto", ask: "Ask", off: "Off", default: "Default" },
          zh: { auto: "自动", ask: "询问", off: "关闭", default: "默认" },
          de: { auto: "Automatisch", ask: "Nachfragen", off: "Aus", default: "Standard" },
          "pt-BR": { auto: "Automático", ask: "Perguntar", off: "Desativado", default: "Padrão" },
        }[locale];
        const show = (value: typeof mode) => value ? text[value] : text.default + " (" + text[defaultApiMode(actionId)] + ")";
        return [{ label: labels.name, to: name }, { label: actionId, from: show(from), to: show(mode) },
          ...(api.allowExternalChannels && (mode ?? defaultApiMode(actionId)) !== "off" ? [labels.externalWarning] : [])];
      },
      pin: [api.id, revision, name, actionId, from, mode],
      async apply() {
        const result = await changeMethods(actor, api.id, { actionId, mode }, agentDimensions(ctx.session.auth.current), { revision, from });
        if (!result.ok) throw new Error("The API changed. Request fresh approval.");
        return { api: name, actionId, mode };
      },
    };
  }
  return changeIntegration(actor, api.updatedAt.getTime(), "api", api, apis, name, input, async patch => {
    const saved = await editCustomApi(actor, api.id, patch);
    return "error" in saved ? saved.error : null;
  });
}

const inviteResults = (done: "invited" | "resent", results: { email: string; error: { code?: string } | null }[]) => ({
  [done]: results.filter(item => !item.error).map(item => item.email),
  failed: results.flatMap(({ email, error }) => error ? [{ email, reason: error.code ?? "request_failed" }] : []),
});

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
      const { batchInviteMembers } = await teamApi();
      const sent = await batchInviteMembers(actor, { emails, role: "member" }, null);
      if (!sent.ok) throw new Error(`Nobody was invited (${sent.error}).`);
      return {
        ...inviteResults("invited", sent.results),
        ...(!await emailSenderFromEnv() && { note: "This deployment does not send email. An admin has to copy each invitation link from the Members page." }),
      };
    },
  };
}

async function listInvitations(actor: Actor) {
  requireAdmin(actor);
  if (actor.sharedRoom) throw new Error("Invited people's email addresses are listed only in a direct chat with Waka or on the Members page.");
  const rows = await (await teamApi()).pendingInvitations(actor);
  return { invitations: rows.map(({ email, role, expiresAt, user }) => ({
    email, role: isOrgAdminRole(role) ? "admin" : "member", invitedBy: user.name, expiresAt: expiresAt.toISOString(), expired: expiresAt.getTime() <= Date.now(),
  })) };
}

async function changeInvitations(actor: Actor, { emails, action }: Input): Promise<Change> {
  requireAdmin(actor);
  const batch = normalizeInviteBatch(emails);
  if (!batch.ok) throw new Error(`Pass 1–${INVITE_BATCH_MAX} valid email addresses.`);
  const resend = action === "resend_invitations";
  if (resend && !await emailSenderFromEnv()) throw new Error("This deployment does not send email. An admin copies the invitation link from the Members page.");
  const { pendingInvitations, resendInvitations, revokeInvitation } = await teamApi();
  const [{ name }, rows] = await Promise.all([team(actor), pendingInvitations(actor, batch.emails)]);
  const unknown = batch.emails.filter(email => !rows.some(row => row.email === email));
  if (unknown.length) throw new Error(`No pending invitation for ${unknown.join(", ")}. Nothing changed.`);
  if (resend && rows.some(row => isOrgAdminRole(row.role))) throw new Error("An invitation to join as an admin is sent again on the Members page. Nothing changed.");
  return {
    heading: resend ? "resendInvite" : "revokeInvite",
    lines: labels => [{ label: labels.team, to: name }, ...(resend ? [{ label: labels.role, to: labels.member }] : []), ...batch.emails.map(item => ({ item }))],
    pin: [name, rows.map(({ id, role, expiresAt }) => [id, role, expiresAt])],
    async apply() {
      if (!resend) {
        for (const { id } of rows) await revokeInvitation(actor, id);
        return { revoked: batch.emails };
      }
      const sent = await resendInvitations(actor, batch.emails);
      if (!sent.ok) throw new Error(`Nothing was sent (${sent.error}).`);
      return inviteResults("resent", sent.results);
    },
  };
}

async function turnOffInviteLink(actor: Actor): Promise<Change> {
  requireAdmin(actor);
  const { readInviteLink, disableInviteLink } = await teamApi();
  const { token } = await readInviteLink(actor);
  if (!token) throw new Error("The team has no invite link. Nothing changed.");
  return {
    heading: "team", lines: labels => [{ label: labels.inviteLink, from: labels.on, to: labels.off }, labels.inviteLinkNote],
    // The link itself is a key to the team. Only its digest is stored with the approval.
    pin: [digest(token)],
    async apply() {
      await disableInviteLink(actor);
      return { inviteLink: "off" };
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

/** Settings of the Slack channel this chat is in, or the reply switch for all of them. It never names other channels here. */
async function changeSlackChannel(actor: Actor, input: Input, ctx: PlanContext): Promise<Change> {
  const { slackThreadId, slackTeamId } = ctx.session.auth.current?.attributes ?? {};
  const channelId = typeof slackThreadId === "string" ? slackThreadTarget(slackThreadId).channelId : "";
  if (!/^[CG]/.test(channelId)) throw new Error("This action works inside an internal Slack channel. In a direct chat, use update_slack_channel_settings.");
  requireAdmin(actor);
  const { defaultModel, replyWithoutMention, replyWithoutMentionInAllChannels: replyAll } = input;
  if ((defaultModel === undefined && replyWithoutMention === undefined) === (replyAll === undefined)) {
    throw new Error("Pass defaultModel or replyWithoutMention for this channel, or only replyWithoutMentionInAllChannels.");
  }
  if (actor.groupDm && replyAll === undefined) throw new Error("A group direct message has no settings of its own and always needs an @mention. This works in channels only. Nothing changed.");
  if (defaultModel !== undefined && usesModelEndpoint(process.env)) throw new Error("This deployment uses a single model.");
  if (defaultModel && !isAllowedModelId(defaultModel, process.env)) throw new Error("That model is not available. Use an id from get_settings.");
  const connection = await slackConnectionForTeam(typeof slackTeamId === "string" ? slackTeamId : undefined, true);
  if (connection?.organizationId !== actor.organizationId) throw new Error("Slack is not connected for this team.");
  const policies = await db.query.slackChannelPolicy.findMany({
    where: { organizationId: actor.organizationId, slackTeamId: connection.slackTeamId }, columns: { slackChannelId: true, defaultModel: true, replyWithoutMention: true },
  });
  const all = connection.replyWithoutMention;
  const own = policies.find(policy => policy.slackChannelId === channelId);
  const model = resolveStoredModelId(own?.defaultModel, process.env);
  const replies = replyAll === undefined ? own?.replyWithoutMention ?? all : all;
  const next = replyAll ?? replyWithoutMention;
  const patch = {
    ...(defaultModel !== undefined && defaultModel !== model && { defaultModel }),
    ...(next !== undefined && next !== replies && { replyWithoutMention: next }),
  };
  const ownReplies = own?.replyWithoutMention ?? null;
  const keepsOwn = replyAll !== undefined && ownReplies !== null && ownReplies !== replyAll;
  const stays = `This channel has its own setting, ${ownReplies ? "on" : "off"}, which stays. Say so and offer to change this channel too.`;
  if (!Object.keys(patch).length) throw new Error("That is already the setting. Nothing changed." + (keepsOwn ? " " + stays : ""));
  const exceptions = replyAll === undefined ? 0 : policies.filter(policy => policy.replyWithoutMention !== null && policy.replyWithoutMention !== replyAll).length;
  return {
    heading: replyAll === undefined ? "channel" : "team",
    lines: (labels, locale) => {
      const reply = slackReplyCopy[locale];
      const shown = (id: string | null) => id ? modelDisplayName(id) : labels.inherit;
      return [
        ...(patch.defaultModel !== undefined ? [{ label: labels.defaultModel, from: shown(model), to: shown(patch.defaultModel) }] : []),
        ...(patch.replyWithoutMention !== undefined ? [
          { label: replyAll === undefined ? reply.thisChannel : reply.allTitle, from: replies ? labels.on : labels.off, to: next ? labels.on : labels.off },
          ...(next ? [replyAll === undefined ? reply.cost : reply.allNote] : []),
          ...(exceptions ? [{ label: reply.keepOwn, to: String(exceptions) }] : []),
          ...(keepsOwn ? [{ label: reply.thisKeepsOwn, to: ownReplies ? reply.replies : reply.needsMention }] : []),
        ] : []),
      ];
    },
    pin: [connection.id, replyAll === undefined ? channelId : "all", model, replies, own?.replyWithoutMention ?? null, exceptions, patch],
    async apply() {
      const saved = await saveSlackChannelPolicies(actor.organizationId, actor.userId, {
        slackTeamId: connection.slackTeamId, connectionId: connection.id, ...(replyAll === undefined ? { updates: [{ channelId, ...patch }] } : patch),
      }, "agent");
      if (!saved) throw new Error("Slack was disconnected. Nothing changed.");
      return { scope: replyAll === undefined ? "this channel" : "all internal channels", ...patch, ...(keepsOwn && { note: stays }) };
    },
  };
}

async function toggleSlackTeamAccounts(actor: Actor, { enabled }: Input): Promise<Change> {
  requireAdmin(actor);
  if (enabled === undefined) throw new Error("Pass whether team accounts in Slack channels should be on.");
  const connection = await db.query.slackConnection.findFirst({
    where: { organizationId: actor.organizationId }, columns: { id: true, allowTeamAccountsInChannels: true },
  });
  if (!connection) throw new Error("Slack is not connected for this team.");
  if (connection.allowTeamAccountsInChannels === enabled) throw new Error(`Team accounts in Slack channels are already ${enabled ? "on" : "off"}. Nothing changed.`);
  return {
    heading: "team",
    lines: labels => {
      const values = [labels.slackTeamAccountsOn, labels.slackPersonalAccounts] as const;
      return [{ label: labels.slackTeamAccounts, from: values[enabled ? 1 : 0], to: values[enabled ? 0 : 1] }];
    },
    pin: [connection.id, enabled],
    async apply() {
      if (!await saveSlackTeamAccounts(actor, enabled)) throw new Error("Slack was disconnected. Nothing changed.");
      return { teamAccountsInSlackChannels: enabled };
    },
  };
}

async function plan(actor: Actor, input: Input, ctx: PlanContext): Promise<Change> {
  switch (input.action) {
    case "disconnect_chat_app": return (await import("../lib/disconnect-chat-app")).disconnectChatApp(actor, input, ctx.session.auth.current!);
    case "update_org": return updateOrg(actor, input, ctx);
    case "toggle_team_skill": case "toggle_managed_skill": return toggleSkill(actor, input);
    case "toggle_system_routine": return toggleRoutine(actor, input);
    case "manage_mcp_server": return changeServer(actor, input);
    case "manage_custom_api": return changeApi(actor, input, ctx);
    case "invite_members": return inviteMembers(actor, input);
    case "resend_invitations": case "revoke_invitations": return changeInvitations(actor, input);
    case "turn_off_invite_link": return turnOffInviteLink(actor);
    case "update_this_slack_channel": return changeSlackChannel(actor, input, ctx);
    case "toggle_slack_team_accounts": return toggleSlackTeamAccounts(actor, input);
    case "set_teams_channel_model": requireAdmin(actor); return (await teamsChanges()).changeTeamsModel(actor, input);
    case "set_teams_setting": requireAdmin(actor); return (await teamsChanges()).changeTeamsSetting(actor, input);
    case "set_teams_access": requireAdmin(actor); return (await teamsChanges()).changeTeamsAccess(actor, input);
    case "request_credits": return askForCredits(actor);
    default: throw new Error("This action changes nothing.");
  }
}

const pinned = (input: Input, change: Change) => JSON.stringify([input.action, ...change.pin]);

export const workspaceSettings = defineTool({
  description: "Read or change the team's settings. Anyone: disconnect_chat_app (own app in direct chat, Slack/Teams for admins), get_settings (names, language, time zone, default model, member count, managed and team skills, MCP servers, custom APIs, out-of-office cover, system routines), list_templates (automation ideas), request_credits (emails the admins). " +
    "Admins: update_org, toggle_managed_skill (built-in), toggle_team_skill, toggle_system_routine (turn on, pause or resume Waka's own checks), test_mcp_server, manage_mcp_server and manage_custom_api (rename, enable, allowExternalChannels, API method permission), " +
    "invite_members (as members only), list_invitations (pending ones, in direct chats), resend_invitations, revoke_invitations, turn_off_invite_link, update_this_slack_channel (inside a Slack channel: its default model, or answering new posts without an @mention here or in all internal channels), " +
    "toggle_slack_team_accounts (whether Waka uses team accounts in Slack channels or only people's own), get_teams_settings, set_teams_setting (Teams switches with enabled, file reading off only), set_teams_channel_model, set_teams_access. " +
    "Change something only when explicitly asked; the requester confirms every change. Adding servers or keys, creating or resetting the invite link, admin roles, removing members, billing and deletion happen in the web console.",
  inputSchema,
  availableInSubagents: false,
  approval: reviewedApproval("workspace-settings-target", async (toolInput, ctx) => {
    const { session } = ctx;
    if (session.schedule) throw new Error("Settings can only be used in a verified internal chat.");
    const input = parse(toolInput);
    if (READS.has(input.action)) return null;
    const actor = await settingsActor(session.auth);
    const change = await plan(actor, input, ctx);
    const locale = input.language ?? await memberLocale(actor.userId);
    return { actor, pin: pinned(input, change), prompt: settingsPrompt(change.heading, change.lines(SETTINGS_LABELS[locale], locale), locale, session.auth.current!.authenticator) };
  }),
  async execute(value, ctx) {
    if (ctx.session.schedule) throw new Error("Settings can only be used in a verified internal chat.");
    const input = parse(value);
    const actor = await settingsActor(ctx.session.auth);
    if (input.action === "get_settings") return readSettings(actor);
    if (input.action === "test_mcp_server") return testServer(actor, input);
    if (input.action === "list_invitations") return listInvitations(actor);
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
    const change = await plan(actor, input, ctx);
    requireSamePlan(pinned(input, change));
    return { ok: true, ...await change.apply() };
  },
});

export default defineDynamic(async ctx => {
  if (ctx.session.schedule) return null;
  const chat = await verifiedChat(ctx.session.auth, () => turnChatAudience(ctx));
  return chat ? { workspace_settings: workspaceSettings } : null;
});
