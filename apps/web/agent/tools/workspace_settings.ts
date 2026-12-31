import { createHash } from "node:crypto";
import { customApiOverrides, db, normalizeMcpServerName, ownApis, tables } from "@waka/db";
import { billingEnabled } from "@waka/db/credits";
import { eq } from "drizzle-orm";
import { defineDynamic, defineTool, type ToolContext } from "eve/tools";
import { z } from "zod";

import { localizedMemberTemplates } from "../../lib/api/automation-templates-api";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { creditRequestCoolingDown, requestCredits } from "../../lib/api/admin-request";
import { draftSchema, editCustomApi } from "../../lib/api/custom-api-config";
import { changeMethods, methodPermission } from "../../lib/api/custom-api-permissions";
import { defaultApiMode } from "../../lib/custom-api";
import { externalChannelsOffered } from "../../lib/teams-config";
import { agentDimensions } from "../lib/product-events";
import { disabledManagedSkills, managedSkillNames, toggleManagedSkill } from "../../lib/api/managed-skills";
import { readModelSettings, saveModelSettings } from "../../lib/api/model-settings";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { pluginCheckSummaries } from "../../lib/api/plugin-checks";
import { setPluginEnabled } from "../../lib/api/plugin-settings";
import { installedPlugins, pluginRevision } from "../../lib/api/plugin-store";
import { pluginPreviewEnabled } from "../../lib/feature-flags";
import { routineTitle, routinesView } from "../../lib/api/proactive-routines";
import { listSkillsForOrg, setSkillEnabledForOrg } from "../../lib/api/skills-api";
import { cloudBrowserSwitch, setAllowMemberCustomTools, setCloudBrowserEnabled, setCoverOutOfOffice } from "../../lib/api/team-settings";
import { emailSenderFromEnv } from "../../lib/email";
import { INVITE_BATCH_MAX, normalizeInviteBatch } from "../../lib/invite-emails";
import { isLocale, LOCALE_LABELS, LOCALES, type Locale } from "../../lib/locale";
import { PAID_MODEL_MESSAGE, requiresPaidModel } from "../../lib/model-access";
import { isAllowedModelId, modelDisplayName, resolveStoredModelId } from "../../lib/model-catalog";
import { teamAdminRecipients } from "../../lib/notification-emails";
import { ROUTINE_KINDS, setRoutinePaused } from "../../lib/proactive-updates";
import { DEFAULT_WAKA_NAME, normalizeTeamPatch, TEAM_LOGO_MAX_CHARS, TEAM_NAME_MAX, WAKA_NAME_MAX } from "../../lib/team-settings";
import { turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { isColleague, teamEmails } from "../lib/connector-reach";
import { consoleUrl } from "../../lib/org-link";
import { pinnedWorkspaceChange } from "../../lib/connector-approval-target";
import { claimReview, claimReviewTarget, reviewedApproval } from "../lib/reviewed-change";
import { SETTINGS_LABELS, settingsPrompt, settingsTitle } from "../lib/settings-approval-copy";
import { parseToolInput } from "../lib/tool-support";
import { settingsActor, verifiedChat } from "../lib/verified-chat";
import { resolveChatFile, workspaceUpload } from "../lib/whatsapp-files";
import { workspaceDirectory } from "../lib/workspace";

/** Every action, with the fields it takes. One flat schema keeps the tool small; model providers reject a union at its root. */
const FIELDS = {
  disconnect_chat_app: ["app"], get_settings: [], list_templates: [], test_mcp_server: ["server"], request_credits: [],
  update_org: ["name", "wakaName", "logo", "locale", "timeZone", "defaultModel", "coverOutOfOffice", "cloudBrowserEnabled", "allowMemberCustomTools"], toggle_managed_skill: ["skill", "enabled"], toggle_team_skill: ["skill", "enabled"],
  toggle_system_routine: ["routine", "enabled"], toggle_plugin: ["plugin", "enabled"], check_plugin_update: ["plugin"], update_plugin: ["plugin"],
  manage_mcp_server: ["server", "newName", "enabled", "allowExternalChannels"], manage_custom_api: ["api", "newName", "enabled", "allowExternalChannels", "permission"],
  invite_members: ["emails"], list_invitations: [], resend_invitations: ["emails"], revoke_invitations: ["emails"], turn_off_invite_link: [],
  get_teams_settings: [], set_teams_channel_model: ["channel", "teamsTeam", "defaultModel"], set_teams_access: ["emails", "teamsAccess"],
  install_team_skill: ["path"], submit_team_skill: ["path"], list_skill_submissions: ["submission"], review_skill_submission: ["submission", "decision", "reason"],
} as const;
type Action = keyof typeof FIELDS;
const READS = new Set<Action>(["get_settings", "list_templates", "test_mcp_server", "check_plugin_update", "list_invitations", "list_skill_submissions", "get_teams_settings"]);

/** Changes that run without a card when an admin asks for them, as the console does without a second question. Access lists, API permissions and credits always ask. */
const REVERSIBLE = new Set<Action>(["update_org", "toggle_managed_skill", "toggle_team_skill", "toggle_system_routine", "manage_mcp_server", "manage_custom_api",
  "invite_members", "resend_invitations", "revoke_invitations", "turn_off_invite_link", "set_teams_channel_model", "submit_team_skill", "review_skill_submission"]);

const inputSchema = z.object({
  action: z.enum(Object.keys(FIELDS) as [Action, ...Action[]]),
  name: z.string().optional().describe("update_org: new team name."),
  wakaName: z.string().nullable().optional().describe("update_org: what Setall calls itself. Null restores the default."),
  logo: z.string().nullable().optional().describe("update_org: workspace path of the team picture. First make a 128x128 PNG, JPEG or WebP copy in the sandbox. Null removes it."),
  locale: z.enum(LOCALES).nullable().optional().describe("update_org: reply language. Null answers in the language of each message."),
  timeZone: z.string().nullable().optional().describe("update_org: IANA name."),
  defaultModel: z.string().nullable().optional().describe("update_org, set_teams_channel_model: a model id from get_settings. Null restores the default."),
  coverOutOfOffice: z.boolean().optional().describe("update_org: whether Setall answers factual questions in Slack for teammates who are away."),
  cloudBrowserEnabled: z.boolean().optional().describe("update_org: whether Setall may use websites in a cloud browser, which takes more credits. Only when get_settings shows it."),
  allowMemberCustomTools: z.boolean().optional().describe("update_org: whether non-admin members may add and use personal MCP servers and custom REST APIs in direct chats."),
  routine: z.enum(ROUTINE_KINDS).optional().describe("toggle_system_routine: heartbeat checks for stuck work, workflow_discovery looks for repeated work."),
  app: z.enum(["whatsapp", "telegram", "imessage"]).optional().describe("disconnect_chat_app: the requester's own account."),
  plugin: z.string().optional().describe("toggle_plugin, check_plugin_update, update_plugin: exact installed plugin name from get_settings."),
  skill: z.string().optional().describe("toggle_managed_skill, toggle_team_skill: exact name from get_settings."),
  server: z.string().optional().describe("test_mcp_server, manage_mcp_server: exact current name."),
  api: z.string().optional().describe("manage_custom_api: exact current name."),
  newName: z.string().optional().describe("manage_mcp_server, manage_custom_api: rename it."),
  enabled: z.boolean().optional().describe("toggle_ and manage_ actions: on or off."),
  allowExternalChannels: z.boolean().optional(),
  permission: methodPermission.optional().describe("manage_custom_api: one method. null restores default."),
  emails: z.array(z.string()).min(1).max(INVITE_BATCH_MAX).optional().describe("invite_members: everyone joins as a member. resend_invitations, revoke_invitations: invited addresses. set_teams_access: the people to change."),
  channel: z.string().optional().describe("set_teams_channel_model: channel name."),
  teamsTeam: z.string().optional().describe("set_teams_channel_model: the channel's Teams team, when several have that channel."),
  teamsAccess: z.enum(["allow", "block"]).nullable().optional().describe("set_teams_access: once anyone is allowed, only allowed people and admins can use Setall in Teams. Neither list affects admins. Null removes them from both lists."),
  path: z.string().optional().describe("install_team_skill, submit_team_skill: folder of the unpacked skill in the session workspace, with SKILL.md at its top."),
  submission: z.string().optional().describe("list_skill_submissions, review_skill_submission: an ID from list_skill_submissions. Listing with it returns that draft in full."),
  decision: z.enum(["publish", "return"]).optional().describe("review_skill_submission."),
  reason: z.string().optional().describe("review_skill_submission: why it is returned, in the admin's words."),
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
const skillChanges = () => import("../lib/skill-submission-changes");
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
  const teamServers = servers.filter(item => item.scope === "team");
  const server = teamServers.find(item => item.name === name);
  if (!server) throw new Error(`No MCP server named "${name}". Check get_settings for the exact name.`);
  return { server, servers: teamServers };
}

const customApis = async ({ organizationId }: Actor) => (await db.query.customApi.findMany({
  where: { ...ownApis, organizationId, ownerMemberId: { isNull: true } }, columns: { id: true, name: true, enabled: true, allowExternalChannels: true, credentialsSealed: true, updatedAt: true, allowedMethods: true }, orderBy: { name: "asc" },
})).map(({ credentialsSealed, ...api }) => ({ ...api, connected: !!credentialsSealed }));

/** `logo` is a digest of the picture, which is up to 200 KB. */
async function team(actor: Actor) {
  const org = await db.query.organization.findFirst({
    where: { id: actor.organizationId },
    columns: { name: true, wakaName: true, logo: true, replyLanguage: true, timeZone: true, coverOutOfOffice: true, allowMemberCustomTools: true },
  });
  if (!org) throw new Error("The team was not found.");
  return { ...org, logo: org.logo ? digest(org.logo) : null, replyLanguage: isLocale(org.replyLanguage) ? org.replyLanguage : null };
}

async function teamPlugins(actor: Actor) {
  if (!await pluginPreviewEnabled(actor.organizationId)) return null;
  return (await installedPlugins(workspaceBlobStore().objects(), actor.organizationId)).filter(item => !item.removing);
}

async function readSettings(actor: Actor) {
  const [{ name, wakaName, logo, replyLanguage, timeZone, coverOutOfOffice, allowMemberCustomTools }, model, memberCount, disabled, { servers }, routines, apis, teamSkills, cloudBrowser, plugins] = await Promise.all([
    team(actor), models(actor), db.$count(tables.member, eq(tables.member.organizationId, actor.organizationId)),
    disabledManagedSkills(workspaceBlobStore().objects(), actor.organizationId), mcpServers().then(({ listMcpServerViews }) => listMcpServerViews(actor)),
    routinesView(actor, "en"), customApis(actor), listSkillsForOrg(actor, workspaceBlobStore()), cloudBrowserSwitch(actor.organizationId), teamPlugins(actor),
  ]);
  const checks = await pluginCheckSummaries(actor.organizationId, plugins ?? []);
  const external = (item: { allowExternalChannels: boolean }) => item.allowExternalChannels && { openToExternalChannels: true };
  return {
    name, wakaName: wakaName ?? DEFAULT_WAKA_NAME, hasPicture: logo !== null, locale: replyLanguage, timeZone, memberCount, isAdmin: isOrgAdminRole(actor.role), coverOutOfOffice, allowMemberCustomTools,
    ...(cloudBrowser !== null && { cloudBrowserEnabled: cloudBrowser }),
    systemRoutines: routines?.items.map(({ kind, title, status, pauseReason, nextEligibleAt }) => ({ routine: kind, title, enabled: status === "active", pauseReason, nextCheck: nextEligibleAt })) ?? [],
    ...(model.multiModelEnabled ? {
      defaultModel: model.workspaceDefaultModel, deploymentDefaultModel: model.deployment.workspace,
      ...(model.paidModelsLocked && { modelRestriction: PAID_MODEL_MESSAGE }),
      availableModels: model.catalog.map(({ id, name }) => ({ id, name })),
    } : { modelChoiceAvailable: false }),
    ...(plugins && { plugins: plugins.map(({ id, name, enabled, skills }) => ({
      name, enabled, skillCount: skills.length, ...(checks.has(id) && { lastUpdateCheck: checks.get(id) }),
    })) }),
    teamSkills: teamSkills.map(({ name, enabled }) => ({ name, enabled })),
    managedSkills: managedSkillNames.map(skill => ({ name: skill, enabled: !disabled.includes(skill) })),
    // Pick fields by name. Team servers only so personal server names never appear in shared channels.
    mcpServers: servers.filter(server => server.scope === "team").map(server => ({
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
  lines: (labels: Labels, locale: Locale, channel: string) => Parameters<typeof settingsPrompt>[1];
  /** The current state and the change. Execution plans again and refuses when this differs from what was approved. */
  pin: unknown[];
  /** It reaches people outside the company, changes when Waka asks, or gives the team something the admin has to read first. It always asks. */
  asks?: boolean;
  /** How many people it affects, when that can be many. */
  people?: number;
  apply: () => Promise<Record<string, unknown>>;
};

export type PlanContext = Pick<ToolContext, "session" | "abortSignal" | "getSandbox">;

/** A workspace image in the form the page saves. The page shrinks it in the browser, here the model makes a small copy first. */
async function picture(path: string, ctx: PlanContext) {
  const sandbox = await ctx.getSandbox();
  const file = await resolveChatFile(sandbox, path, await workspaceDirectory(ctx), ctx.abortSignal, !!ctx.session.auth.current?.attributes.webAudience);
  const { filename, data, mimeType } = await workspaceUpload(sandbox, file, ctx.abortSignal);
  return { filename, logo: `data:${mimeType};base64,${data.toString("base64")}` };
}

const INVALID_PROFILE: Record<string, string> = {
  team_name_invalid: `The team name must be 1–${TEAM_NAME_MAX} characters.`,
  waka_name_invalid: `Setall's name must be at most ${WAKA_NAME_MAX} characters.`,
  logo_invalid: `The team picture must be a PNG, JPEG or WebP file of at most ${Math.floor(TEAM_LOGO_MAX_CHARS / 4 * 3 / 1000) - 1} KB. Make a 128x128 copy in the sandbox and pass its path.`,
  time_zone_invalid: "The time zone must be an IANA name such as Europe/Berlin.",
};

const NO_BROWSER = "This installation does not offer the cloud browser to this team. Nothing changed.";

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
    const { multiModelEnabled, paidModelsLocked, workspaceDefaultModel, deployment } = await models(actor);
    if (!multiModelEnabled) throw new Error("This deployment uses a single model.");
    if (paidModelsLocked && requiresPaidModel(defaultModel)) throw new Error(PAID_MODEL_MESSAGE);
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
  const memberCustom = input.allowMemberCustomTools === current.allowMemberCustomTools ? undefined : input.allowMemberCustomTools;
  const hadBrowser = input.cloudBrowserEnabled === undefined ? undefined : await cloudBrowserSwitch(actor.organizationId);
  if (hadBrowser === null) throw new Error(NO_BROWSER);
  const browser = input.cloudBrowserEnabled === hadBrowser ? undefined : input.cloudBrowserEnabled;
  if (!changesProfile && !model && cover === undefined && memberCustom === undefined && browser === undefined) throw new Error("Pass at least one setting that differs from the current one. Nothing changed.");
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
      ...(memberCustom !== undefined ? [{ label: labels.allowMemberCustomTools, from: memberCustom ? labels.off : labels.on, to: memberCustom ? labels.on : labels.off }] : []),
      ...(browser !== undefined ? [{ label: labels.cloudBrowser, from: browser ? labels.off : labels.on, to: browser ? labels.on : labels.off }] : []),
    ],
    pin: [current, { ...patch, ...(patch.logo && { logo: logoDigest }) }, model, cover, memberCustom, browser],
    async apply() {
      if (browser !== undefined && !await setCloudBrowserEnabled(actor, browser)) throw new Error(NO_BROWSER);
      if (changesProfile) {
        const { updateTeamProfile } = await teamApi();
        await updateTeamProfile(actor, patch);
      }
      if (cover !== undefined) await setCoverOutOfOffice(actor, cover);
      if (memberCustom !== undefined) await setAllowMemberCustomTools(actor, memberCustom);
      if (model) {
        const saved = await saveModelSettings(actor, { workspaceDefaultModel: model.stored });
        if (!saved.ok) throw new Error(`The default model was not changed (${saved.error}).${changesProfile || cover !== undefined || memberCustom !== undefined || browser !== undefined ? " The other settings were saved." : ""}`);
      }
      const { name, wakaName, hasPicture, locale, timeZone, coverOutOfOffice, allowMemberCustomTools, cloudBrowserEnabled, ...rest } = await readSettings(actor);
      return { name, wakaName, hasPicture, locale, timeZone, coverOutOfOffice, allowMemberCustomTools, ...(cloudBrowserEnabled !== undefined && { cloudBrowserEnabled }), ...("defaultModel" in rest && { defaultModel: rest.defaultModel }) };
    },
  };
}

async function pluginSource(actor: Actor, { plugin }: Input) {
  requireAdmin(actor);
  const item = (await teamPlugins(actor))?.find(p => p.name === plugin);
  if (!item) throw new Error("This plugin is not available. Check get_settings.");
  if (!item.github) throw new Error("Compare a new ZIP on the plugin page in Integrations.");
  if (item.branch === null) throw new Error("This plugin is fixed at its installed revision and does not track a branch.");
  if (!item.branch) throw new Error("Choose the original branch on the plugin page in Integrations first.");
  return item;
}

const stalePluginMessage = "The plugin state changed after the preview. Nothing was updated. Ask the user to request the update again in this chat for fresh approval.";

async function compareSource(actor: Actor, input: Input, previous?: string) {
  const item = await pluginSource(actor, input);
  const { checkPluginUpdate, pluginUpdatePin } = await import("../../lib/api/plugin-update");
  const pinned = previous ? z.tuple([z.literal("update_plugin"), pluginUpdatePin]).parse(JSON.parse(previous))[1] : undefined;
  const result = await checkPluginUpdate(actor, item.id, null, null, { pinned });
  if ("stateChanged" in result) throw new Error(stalePluginMessage);
  if (!result.ok && result.error === "rate_limit") throw new Error("GitHub is limiting checks. Try again later. See get_settings for the last successful check.");
  if (!result.ok) throw new Error(result.error === "source"
    ? "The saved repository, branch or plugin directory could not be read. Check this source in Integrations."
    : "This plugin changed or is no longer available. Review it in Integrations.");
  return { item, result };
}

async function checkPlugin(actor: Actor, input: Input) {
  const { item, result } = await compareSource(actor, input);
  const { plugin } = input;
  const { services, version, ...diff } = result.diff;
  const label = (value?: string) => value && value.length > 80 ? value.slice(0, 79).toWellFormed() + "…" : value;
  return { plugin, installedVersion: label(item.version), version: label(version), ...diff,
    services: { added: services.added.length, modified: services.modified.length, removed: services.removed.length },
    thisCheckMadeNoChanges: true };
}

async function reviewPluginUpdate(actor: Actor, input: Input, key: string, locale: Locale, channel: string) {
  requireAdmin(actor);
  const previous = await pinnedWorkspaceChange(actor.organizationId, actor.userId, key);
  const { result } = await compareSource(actor, input, previous);
  const { pin, diff: { files, services, skills, scripts } } = result;
  if (!pin) throw new Error("This plugin has no file changes to install.");
  const labels = SETTINGS_LABELS[locale];
  const domains = (items: string[]) => [...new Set(items.map(s => s.slice(s.lastIndexOf(" · ") + 3)))];
  const changed = domains([...services.added, ...services.modified]);
  const lines: Parameters<typeof settingsPrompt>[1] = [
    { to: pin.name + " · " + pin.commit!.slice(0, 12) }, { label: labels.status, to: pin.enabled ? labels.on : labels.off },
    { label: labels.pluginFiles, to: "+" + files.added + "  ~" + files.modified + "  −" + files.removed },
  ];
  for (const [label, names] of [[labels.pluginAddedSkills, skills.added], [labels.pluginChangedSkills, skills.modified],
    [labels.pluginRemovedSkills, skills.removed], [labels.pluginRemovedServices, domains(services.removed)],
    [labels.pluginServices, changed]] as const) {
    if (names.length) lines.push({ label, to: names.join(", ") });
  }
  if (scripts) lines.push({ label: labels.pluginScripts, to: String(scripts) });
  if (changed.length) lines.push(labels.pluginSignIn);
  lines.push({ label: labels.pluginDetails, to: consoleUrl("/connector?plugin=" + pin.id, actor.organizationId) });
  return { pin: JSON.stringify([input.action, pin]), prompt: settingsPrompt("pluginUpdate", lines, locale, channel) };
}

async function updatePlugin(actor: Actor, input: Input, ctx: Pick<ToolContext, "session" | "callId" | "approval">) {
  requireAdmin(actor);
  const approved = await claimReviewTarget("workspace-settings-target", actor, ctx);
  const { applyPluginUpdate, pluginUpdatePin } = await import("../../lib/api/plugin-update");
  const parsed = z.tuple([z.literal("update_plugin"), pluginUpdatePin]).safeParse(JSON.parse(approved));
  const pin = parsed.data?.[1];
  if (!pin || !pin.commit || pin.name !== input.plugin) throw new Error("Request fresh approval for this plugin.");
  const result = await applyPluginUpdate(actor, pin);
  if ("stateChanged" in result) throw new Error(stalePluginMessage);
  if (!result.ok && result.error === "rate_limit") throw new Error("GitHub is limiting checks. Try again later. See get_settings for the last successful check.");
  if (!result.ok) throw new Error(result.error === "team_limit" ? "The updated plugin exceeds team storage limits."
    : "The reviewed package or installation is no longer available. Check the plugin in Integrations and request fresh approval.");
  return result;
}

async function togglePlugin(actor: Actor, { plugin, enabled }: Input): Promise<Change> {
  requireAdmin(actor);
  if (!plugin || enabled === undefined) throw new Error("Pass the plugin's exact name and whether it should be on.");
  const item = (await teamPlugins(actor))?.find(p => p.name === plugin);
  if (!item) throw new Error("This plugin is not available. Check get_settings.");
  if (item.enabled === enabled) throw new Error("This plugin is already in that state.");
  return {
    heading: enabled ? "pluginOn" : "pluginOff",
    lines: labels => [{ to: plugin }, { label: labels.status, from: enabled ? labels.off : labels.on, to: enabled ? labels.on : labels.off },
      { label: labels.pluginSkills, to: String(item.skills.length) }, enabled ? labels.pluginOnNote : labels.pluginOffNote],
    pin: [item.id, pluginRevision(item), plugin, item.enabled, enabled],
    async apply() {
      const result = await setPluginEnabled(actor, item.id, enabled, pluginRevision(item));
      if (!result.ok || !result.changed) throw new Error("Plugin not changed. Check its current state and request fresh approval.");
      return { plugin, enabled };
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
  const external = input.allowExternalChannels ?? item.allowExternalChannels;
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
    asks: external && (changed || enabled && !item.enabled),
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
    if ([input.enabled, input.newName, input.allowExternalChannels].some(v => v !== undefined)) throw new Error("Change method permissions separately.");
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
      pin: [api.id, revision, name, actionId, from, mode], asks: true,
      async apply() {
        const result = await changeMethods(actor, api.id, { actionId, mode }, agentDimensions(ctx.session.auth.current), { revision, from: [from] });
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

/** Invitations to a colleague's address can run without a card. Any other address may belong to someone outside. */
async function invited({ organizationId, userId }: Actor, emails: string[]) {
  const mail = await teamEmails(organizationId, userId);
  return { people: emails.length, asks: !emails.every(email => isColleague(mail, email)) };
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
    ...await invited(actor, emails),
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
    ...(resend && await invited(actor, batch.emails)),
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

async function plan(actor: Actor, input: Input, ctx: PlanContext): Promise<Change> {
  switch (input.action) {
    case "disconnect_chat_app": return (await import("../lib/disconnect-chat-app")).disconnectChatApp(actor, input, ctx.session.auth.current!);
    case "update_org": return updateOrg(actor, input, ctx);
    case "toggle_plugin": return togglePlugin(actor, input);
    case "toggle_team_skill": case "toggle_managed_skill": return toggleSkill(actor, input);
    case "toggle_system_routine": return toggleRoutine(actor, input);
    case "manage_mcp_server": return changeServer(actor, input);
    case "manage_custom_api": return changeApi(actor, input, ctx);
    case "invite_members": return inviteMembers(actor, input);
    case "resend_invitations": case "revoke_invitations": return changeInvitations(actor, input);
    case "turn_off_invite_link": return turnOffInviteLink(actor);
    case "set_teams_channel_model": requireAdmin(actor); return (await teamsChanges()).changeTeamsModel(actor, input);
    case "set_teams_access": requireAdmin(actor); return (await teamsChanges()).changeTeamsAccess(actor, input);
    case "install_team_skill": return (await skillChanges()).installSkill(actor, input, ctx);
    case "submit_team_skill": return (await skillChanges()).submitSkill(actor, input, ctx);
    case "review_skill_submission": return (await skillChanges()).reviewSkill(actor, input);
    case "request_credits": return askForCredits(actor);
    default: throw new Error("This action changes nothing.");
  }
}

const pinned = (input: Input, change: Change) => JSON.stringify([input.action, ...change.pin]);

const settingsTool = (plugins: boolean) => defineTool({
  description: "Read or change the team's settings. Anyone: disconnect_chat_app (their own WhatsApp, Telegram or iMessage, in direct chat), get_settings (names, language, time zone, default model, member count, managed and team skills, MCP servers, custom APIs, out-of-office cover, system routines), list_templates (automation ideas), request_credits (emails the admins), submit_team_skill (a member sends a skill draft to the admins to publish for the whole team), list_skill_submissions (own drafts and their outcome; admins also see those waiting for them). " +
    "Admins: install_team_skill (preview and approve an unpacked outside skill before installing it for the team, including replacements; always shows a card), update_org, toggle_managed_skill (built-in), toggle_team_skill, toggle_system_routine (turn on, pause or resume Setall's own checks), test_mcp_server, manage_mcp_server and manage_custom_api (rename, enable, allowExternalChannels, API method permission), " +
    "invite_members (as members only), list_invitations (pending ones), resend_invitations, revoke_invitations, turn_off_invite_link, " +
    "get_teams_settings, set_teams_channel_model, set_teams_access, review_skill_submission (publish or return a member's draft). " +
    (plugins ? "get_settings also lists installed plugins. Admins can check_plugin_update to compare an installed GitHub plugin with its saved branch (read-only). Use update_plugin only on an explicit request to install that GitHub update, or toggle_plugin to turn it on or off. Both require approval. Never substitute another repository or web search for an unavailable plugin source. " : "") +
    "Change something only when explicitly asked. When a change needs approval, the requester sees a card by itself. Disconnecting Slack or Teams, the Teams switches, adding servers or keys, creating or resetting the invite link, admin roles, confirming departments, removing members, billing and deletion happen in the web console.",
  inputSchema: plugins ? inputSchema : inputSchema.omit({ plugin: true }).extend({ action: inputSchema.shape.action.exclude(["toggle_plugin", "check_plugin_update", "update_plugin"]) }),
  availableInSubagents: false,
  approval: reviewedApproval("workspace-settings-target", async (toolInput, ctx, key) => {
    const { session } = ctx;
    if (session.schedule) throw new Error("Settings can only be used in a verified internal chat.");
    const input = parse(toolInput);
    if (READS.has(input.action)) return null;
    const actor = await settingsActor(session.auth);
    const locale = input.language ?? await memberLocale(actor.userId);
    const channel = session.auth.current!.authenticator;
    if (input.action === "update_plugin") {
      return { actor, ...await reviewPluginUpdate(actor, input, key, locale, channel), check: undefined };
    }
    const change = await plan(actor, input, ctx);
    const check = REVERSIBLE.has(input.action) && !change.asks ? {
      action: "workspace_settings." + input.action, locale, reaches: "only the team's own settings in Setall",
      people: change.people,
      description: input.action === "submit_team_skill" ? "Sends a skill this person has in the chat to the team's admins, who decide whether to publish it."
        : input.action === "review_skill_submission" ? "Returns a submitted skill to the colleague who wrote it, with the reason. They can submit it again."
        : input.action === "invite_members" ? "Invites these colleagues to the team in Setall as members. An admin can withdraw an invitation or remove a member."
        : "Changes the team's settings in Setall. An admin can change them back.",
      input: { change: settingsTitle(change.heading, "en"), details: change.lines(SETTINGS_LABELS.en, "en", channel) },
    } : undefined;
    return { actor, pin: pinned(input, change), check, prompt: settingsPrompt(change.heading, change.lines(SETTINGS_LABELS[locale], locale, channel), locale, channel) };
  }),
  async execute(value, ctx) {
    if (ctx.session.schedule) throw new Error("Settings can only be used in a verified internal chat.");
    const input = parse(value);
    const actor = await settingsActor(ctx.session.auth);
    if (input.action === "get_settings") return readSettings(actor);
    if (input.action === "check_plugin_update") return checkPlugin(actor, input);
    if (input.action === "update_plugin") return updatePlugin(actor, input, ctx);
    if (input.action === "test_mcp_server") return testServer(actor, input);
    if (input.action === "list_invitations") return listInvitations(actor);
    if (input.action === "list_skill_submissions") return (await skillChanges()).listSkillSubmissions(actor, input);
    if (input.action === "get_teams_settings") {
      requireAdmin(actor);
      return (await teamsChanges()).teamsSettings(actor, ctx.session.auth);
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

export const workspaceSettings = settingsTool(false);
export const workspaceSettingsWithPlugins = settingsTool(true);

export default defineDynamic(async ctx => {
  if (ctx.session.schedule) return null;
  const chat = await verifiedChat(ctx.session.auth, () => turnChatAudience(ctx));
  if (!chat) return null;
  return { workspace_settings: await pluginPreviewEnabled(chat.organizationId) ? workspaceSettingsWithPlugins : workspaceSettings };
});
