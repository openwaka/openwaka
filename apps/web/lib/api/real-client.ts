/**
 * Fetch helpers for workbench and account pages that call the organization API.
 * Auth is the Better Auth session cookie (same-origin); no user id is sent by the client.
 */
import type { CustomOAuthClient } from "@waka/connector-client";
import type { ActivityChange, ActivitySource } from "../activity";
import { MeContextResponseSchema, type MeContextBody } from "../contracts/me";
import type { ServiceSource } from "../integration-platforms";
import type { Locale } from "../locale";
import type { SlackChannelsPatchPayload } from "../slack-channels-view-model";
import type { DocAccessRequest } from "@waka/protocol/web-chat";
import type { UsageRange } from "../billing-model";
import type { PromotionInput, PromotionQuote } from "../billing/stripe";
import type { InvitationPreview } from "./invitation-preview";

type JsonBody = Record<string, unknown> & { items?: unknown[]; empty?: boolean; error?: unknown };

/**
 * Never throws and never returns a null body, so each caller's non-200 path handles every failure. Callers set busy and
 * loading flags around this call; a throw or a null body used to leave those flags set forever.
 * - No response (offline, DNS, connection reset): status 0 and `{ error: "NETWORK_ERROR" }` (errorCopyKey's network copy).
 * - A body that is not a JSON object (a proxy's HTML error page): `{}`.
 */
export async function sendJson(url: string, method: string, payload?: unknown): Promise<{ status: number; body: JsonBody }> {
  return send(url, {
    method,
    headers: payload === undefined ? undefined : { "content-type": "application/json" },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function send(url: string, init: RequestInit): Promise<{ status: number; body: JsonBody }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, credentials: "same-origin" });
  } catch {
    return { status: 0, body: { error: "NETWORK_ERROR" } };
  }
  const body: unknown = await res.json().catch(() => null);
  return { status: res.status, body: (body !== null && typeof body === "object" ? body : {}) as JsonBody };
}

async function getJson(url: string) {
  return sendJson(url, "GET");
}

export type { MeOrganization } from "../contracts/me";

export async function fetchMeContext(): Promise<{ status: number; body: Partial<MeContextBody> & { error?: unknown } }> {
  const { status, body } = await getJson("/api/me/context?goals=1&activity=1&unifiedGoals=1&pluginPreview=1");
  if (status !== 200) return { status, body };
  const parsed = MeContextResponseSchema.safeParse(body);
  return { status, body: parsed.success ? parsed.data : {} };
}

/** Fetch the invitation preview before sign-in. A 404 covers missing, expired and processed invitations. */
export async function fetchInvitationPreview(id: string) {
  return getJson(`/api/invitations/${encodeURIComponent(id)}`) as Promise<{
    status: number;
    body: Partial<InvitationPreview>;
  }>;
}

/** `invoiceAfter`: the next page of invoices (`invoiceNextCursor`). */
export async function fetchOrgBilling(orgId: string, invoiceAfter?: string) {
  return getJson(`/api/orgs/${orgId}/billing${invoiceAfter ? `?invoiceAfter=${encodeURIComponent(invoiceAfter)}` : ""}`);
}

/** `self`: only the caller's own usage, also for an admin. */
export function fetchOrgBillingUsage(orgId: string, range: UsageRange, self = false) {
  return getJson(`/api/orgs/${orgId}/billing/usage?range=${range}${self ? "&scope=self" : ""}`);
}

/** The team's balance and, while credits are reserved, the available amount. No Stripe call. */
export async function fetchOrgBillingBalance(orgId: string) {
  return getJson(`/api/orgs/${orgId}/billing?view=balance`);
}

export async function fetchOrgSetup(orgId: string) {
  return getJson(`/api/orgs/${orgId}/setup`);
}

export async function fetchOrgReminders(orgId: string) {
  return getJson(`/api/orgs/${orgId}/reminders`);
}

export function fetchEventHandlers(orgId: string) {
  return getJson(`/api/orgs/${orgId}/event-triggers`);
}

/** Where an event automation can send its results. Slow for a team with many Slack channels. */
export function fetchEventDestinations(orgId: string, view: "destinations" | "teams" = "destinations") {
  return getJson(`/api/orgs/${orgId}/event-triggers?view=${view}`);
}

/** What the member gave Waka to do, with their separate conversations. */
export function fetchOrgJobs(orgId: string, archived: boolean) {
  return getJson(`/api/orgs/${orgId}/jobs${archived ? "?archived=1" : ""}`);
}

export function fetchOrgGoals(orgId: string, scope?: "channels" | "team") {
  return getJson(`/api/orgs/${orgId}/goals${scope ? "?scope=" + scope : ""}`);
}

export function fetchOrgGoal(orgId: string, goalId: string) {
  return getJson(`/api/orgs/${orgId}/goals/${encodeURIComponent(goalId)}`);
}

export function fetchOrgActivity(orgId: string) {
  return getJson(`/api/orgs/${orgId}/activity`);
}

/** Handled items from before `before`, newest first. */
export function fetchActivityHistory(orgId: string, source: ActivitySource | null, before: string | null) {
  const query = new URLSearchParams({ ...(source ? { source } : {}), ...(before ? { before } : {}) });
  return getJson(`/api/orgs/${orgId}/activity/history${query.size ? `?${query}` : ""}`);
}

export function fetchActivityRequests(orgId: string) {
  return getJson(`/api/orgs/${orgId}/activity/requests`);
}

export function changeActivity(orgId: string, id: string, change: ActivityChange) {
  return sendJson(`/api/orgs/${orgId}/activity`, "PATCH", { id, change });
}

export type OrgGoalChange = { action: "pause" | "complete" | "resume" | "stop" } | { action: "cap"; capCredits: number } | { action: "visibility"; visibility: "personal" | "org" }
  | { action: "reopen"; capCredits?: number }
  /** Everyone who may open the conversation, besides the owner. */
  | { action: "people"; memberIds: string[] }
  /** Offer the goal to one of them. Null ends the offer. */
  | { action: "offer"; memberId: string | null }
  /** The offered person takes over, with a new cap if no credits are left. */
  | { action: "accept"; capCredits?: number };

/** Pause, resume, stop, change the credit cap, decide who sees the goal or hand it over. */
export function changeOrgGoal(orgId: string, goalId: string, change: OrgGoalChange) {
  return sendJson(`/api/orgs/${orgId}/goals/${encodeURIComponent(goalId)}`, "PATCH", change);
}

export function reminderDetailUrl(orgId: string, reminderId: string, runId?: string | null) {
  return `/api/orgs/${orgId}/reminders/${reminderId}${runId ? `?run=${encodeURIComponent(runId)}` : ""}`;
}

/** Where a shared chat's results go. Asks the chat app for the room's name, so only the form requests it. */
export function reminderRoomUrl(orgId: string, reminderId: string) {
  return `${reminderDetailUrl(orgId, reminderId)}?room=1`;
}

export async function fetchTaskApprovals(orgId: string, reminderId: string) {
  return getJson(`${reminderDetailUrl(orgId, reminderId)}/approvals`);
}

export async function revokeTaskApproval(orgId: string, reminderId: string, approvalId: string) {
  return sendJson(`${reminderDetailUrl(orgId, reminderId)}/approvals/${encodeURIComponent(approvalId)}`, "DELETE");
}

export async function fetchReminderRoom(orgId: string, reminderId: string) {
  return getJson(reminderRoomUrl(orgId, reminderId));
}

export async function fetchOrgReminder(orgId: string, reminderId: string, runId?: string | null) {
  return getJson(reminderDetailUrl(orgId, reminderId, runId));
}

export async function createOrgReminder(orgId: string, payload: unknown) {
  return sendJson(`/api/orgs/${orgId}/reminders`, "POST", payload);
}

export async function updateOrgReminder(orgId: string, reminderId: string, payload: unknown, markComplete = false) {
  return sendJson(`/api/orgs/${orgId}/reminders/${reminderId}${markComplete ? "?markComplete=1" : ""}`, "PATCH", payload);
}

export async function deleteOrgReminder(orgId: string, reminderId: string, markComplete = false) {
  return sendJson(`/api/orgs/${orgId}/reminders/${reminderId}${markComplete ? "?markComplete=1" : ""}`, "DELETE");
}

export async function runOrgReminder(orgId: string, reminderId: string) {
  return sendJson(`/api/orgs/${orgId}/reminders/${reminderId}/run`, "POST");
}

export async function fetchOrgChannels(orgId: string) {
  return getJson(`/api/orgs/${orgId}/channels`);
}

export function readWhatsappLink(orgId: string) { return getJson(`/api/orgs/${orgId}/channels/whatsapp`); }
export function startWhatsappLink(orgId: string) { return sendJson(`/api/orgs/${orgId}/channels/whatsapp`, "POST"); }
export function readTelegramLink(orgId: string) { return getJson(`/api/orgs/${orgId}/channels/telegram`); }
export function startTelegramLink(orgId: string) { return sendJson(`/api/orgs/${orgId}/channels/telegram`, "POST"); }
export function readImessageLink(orgId: string) { return getJson(`/api/orgs/${orgId}/channels/imessage`); }
export function startImessageLink(orgId: string) { return sendJson(`/api/orgs/${orgId}/channels/imessage`, "POST"); }

/** Email for the caller in this team. `defaultOrgId` is null until they choose which team their emails go to. */
export type EmailChannel = {
  configured: boolean; enabled: boolean; address: string | null; senderEmail: string; emailVerified: boolean;
  pending: { token: string; subject: string; preview: string; attachments: number; receivedAt: string; expiresAt: string }[];
  defaultOrgId: string | null; eligibleOrgs: { orgId: string; orgName: string }[];
};

export function readEmailChannel(orgId: string) {
  return getJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/email`) as Promise<{ status: number; body: EmailChannel & { error?: unknown } }>;
}

export function updateDefaultEmailOrg(orgId: string, defaultOrgId: string) {
  return sendJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/email`, "PUT", { defaultOrgId });
}

/** One approval Waka asked for by email. Only the person it asked can read or answer it. */
export type EmailApproval = {
  status: "pending" | "settled"; outcome: string | null; prompt: string; batchSize: number | null; locale: Locale;
  options: { id: string; label: string }[];
};

export function readEmailApproval(token: string) {
  return getJson(`/api/approvals/${encodeURIComponent(token)}`) as Promise<{ status: number; body: EmailApproval & { error?: unknown } }>;
}

export function answerEmailApproval(token: string, optionId: "approve" | "deny") {
  return sendJson("/eve/v1/email/approvals", "POST", { token, optionId });
}

export function readTeamsConnection(orgId: string) {
  return getJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/teams`);
}

export function updateTeamsAccess(orgId: string, connectionId: string, access: { allowAutoJoin: boolean } | { allowExternalConnections: boolean }) {
  return sendJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/teams`, "PATCH", { connectionId, ...access });
}

export type TeamsSettingsChange =
  | { emails: string[]; access: "allow" | "block" | null }
  | { channelId: string; defaultModel: string | null };

export function readTeamsSettings(orgId: string) {
  return getJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/teams/settings`);
}

export function updateTeamsSettings(orgId: string, connectionId: string, change: TeamsSettingsChange) {
  return sendJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/teams/settings`, "PATCH", { connectionId, ...change });
}

export function disableTeamsFileReading(orgId: string, connectionId: string) {
  return sendJson("/api/teams/files/consent", "DELETE", { orgId, connectionId });
}

export function disconnectTeamsConnection(orgId: string, connectionId: string) {
  return sendJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/teams`, "DELETE", { connectionId });
}

export function readSlackConnection(orgId: string) { return getJson(`/api/orgs/${orgId}/channels/slack`); }

export function readPublicSlackChannels(orgId: string) {
  return getJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/slack/join`);
}

export function joinSlackChannels(orgId: string, channelIds: string[]) {
  return sendJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/slack/join`, "POST", { channelIds });
}

export function readSlackChannels(orgId: string) {
  return getJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/slack/channels`);
}

export function updateSlackChannels(orgId: string, body: SlackChannelsPatchPayload) {
  return sendJson(`/api/orgs/${encodeURIComponent(orgId)}/channels/slack/channels`, "PATCH", body);
}

export async function unbindOrgChannel(orgId: string, platform: string) {
  return sendJson(`/api/orgs/${orgId}/channels/${platform}`, "DELETE");
}

/** The whole visible catalog; the integrations page searches, filters and pages it itself. */
export async function fetchConnectorCatalog(orgId: string) {
  return getJson(`/api/orgs/${orgId}/connectors`);
}

/** Supply connectionId to reconnect an account, or omit it to add one. label applies only to new accounts. The server validates it before authorization and the page renames the account on success. */
export async function startConnectorOAuth(orgId: string, service: string, target: { connectionId?: string; scope?: "personal" | "team"; label?: string }) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/oauth`, "POST", target);
}

export async function saveConnectorApiKey(
  orgId: string,
  service: string,
  payload: { apiKey: string; extra?: Record<string, string>; connectionId?: string; scope?: "personal" | "team"; label?: string },
) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/api-key`, "POST", payload);
}

export async function saveConnectorCustom(orgId: string, service: string, values: Record<string, string>, target: { connectionId?: string; scope?: "personal" | "team"; label?: string }) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/custom`, "POST", { values, ...target });
}

export async function fetchConnectorAccounts(orgId: string, service: string) {
  return getJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts`);
}

export async function renameConnectorAccount(orgId: string, service: string, id: string, label: string) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}`, "PATCH", { label });
}

/** Tool permissions of an app account. */
export function connectorToolsUrl(orgId: string, service: string, id: string) {
  return `/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}/tools`;
}

/** Tool permissions of a custom API. */
export function customApiToolsUrl(orgId: string, id: string) {
  return `/api/orgs/${orgId}/custom-apis/${encodeURIComponent(id)}/tools`;
}

/** Tool permissions of a custom MCP server. */
export function mcpToolsUrl(orgId: string, id: string) {
  return `/api/orgs/${orgId}/mcp-servers/${encodeURIComponent(id)}/tools`;
}

/** Everything connected or built in, across every source. */
export function fetchIntegrations(orgId: string, part?: "local" | "services", signal?: AbortSignal) {
  return send(`/api/orgs/${orgId}/integrations${part ? "?part=" + part : ""}`, { method: "GET", signal });
}

function serviceUrl(orgId: string, source: ServiceSource, path: string) {
  return `/api/orgs/${orgId}/integrations/${source}/${path}`;
}

/** Tool permissions of a social or ad account. */
export function serviceToolsUrl(orgId: string, source: ServiceSource, targetId: string) {
  return serviceUrl(orgId, source, `${encodeURIComponent(targetId)}/tools`);
}

export function startServiceSignIn(orgId: string, source: ServiceSource, payload: { platform: string; reconnectId?: string }) {
  return sendJson(serviceUrl(orgId, source, "connect"), "POST", payload);
}

export function fetchServiceSignIn(orgId: string, source: ServiceSource, sessionId: string, reconnect: boolean) {
  return getJson(serviceUrl(orgId, source, `connect/${encodeURIComponent(sessionId)}${reconnect ? "?reconnect=1" : ""}`));
}

export function disconnectServiceAccount(orgId: string, source: ServiceSource, targetId: string) {
  return sendJson(serviceUrl(orgId, source, encodeURIComponent(targetId)), "DELETE");
}

export async function saveConnectorAccountScope(orgId: string, service: string, id: string, scope: "personal" | "department" | "team", expectedScope: "personal" | "shared" | "department" | "team", department?: string | null) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}`, "PATCH", { scope, expectedScope, ...(scope === "department" && { department }) });
}

/** Replaces the whole list. An empty one makes the account private again. */
export async function shareConnectorAccount(orgId: string, service: string, id: string, sharedMemberIds: string[]) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}`, "PATCH", { sharedMemberIds });
}

/** Give up an account a teammate shares with the current member. */
export async function leaveConnectorAccount(orgId: string, service: string, id: string) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}`, "PATCH", { leaveShared: true });
}

export async function saveConnectorAccountExternalAccess(orgId: string, service: string, id: string, allowExternalChannels: boolean) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}`, "PATCH", { allowExternalChannels });
}

export async function saveConnectorCommentRequests(orgId: string, service: string, id: string, commentRequests: boolean) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}`, "PATCH", { commentRequests });
}

export async function disconnectConnectorAccount(orgId: string, service: string, id: string) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/accounts/${encodeURIComponent(id)}`, "DELETE");
}

export function comparePluginSource(orgId: string, form: FormData, confirm = false) {
  return send("/api/orgs/" + orgId + "/plugins/updates", { method: confirm ? "PUT" : "POST", body: form });
}

export function inspectPluginSource(orgId: string, form: FormData, install = false) {
  return send("/api/orgs/" + orgId + "/plugins" + (install ? "" : "/preview"), { method: "POST", body: form });
}

/** Custom team MCP. Credentials are write-only: the list exposes only the auth type and header names. */
export async function fetchMcpServers(orgId: string) {
  return getJson(`/api/orgs/${orgId}/mcp-servers`);
}

export async function addMcpServerRequest(orgId: string, payload: unknown) {
  return sendJson(`/api/orgs/${orgId}/mcp-servers`, "POST", payload);
}

/** Omitting auth preserves stored credentials. */
export async function updateMcpServerRequest(orgId: string, id: string, payload: unknown) {
  return sendJson(`/api/orgs/${orgId}/mcp-servers/${encodeURIComponent(id)}`, "PATCH", payload);
}

export async function fetchBrowserSignIns(orgId: string) {
  return getJson(`/api/orgs/${orgId}/browser-sign-ins`);
}

export async function removeBrowserSignIn(orgId: string, id: string) {
  return sendJson(`/api/orgs/${orgId}/browser-sign-ins/${encodeURIComponent(id)}`, "DELETE");
}

export async function fetchDevices() {
  return getJson("/api/me/devices");
}

/** Signs out one device of the signed-in person, or without an id every other one. */
export async function signOutDevices(id?: string) {
  return sendJson(id === undefined ? "/api/me/devices" : `/api/me/devices/${encodeURIComponent(id)}`, "DELETE");
}

export async function deleteMcpServerRequest(orgId: string, id: string) {
  return sendJson(`/api/orgs/${orgId}/mcp-servers/${encodeURIComponent(id)}`, "DELETE");
}

/** `{ id }` tests the saved server; `url` / `auth` tests new values (when editing, id without auth reuses stored credentials). */
/** Start OAuth for a saved server: returns the authorization URL for the popup (and sets the callback cookie). */
export async function startMcpOAuthRequest(orgId: string, id: string) {
  return sendJson(`/api/orgs/${orgId}/mcp-servers/${encodeURIComponent(id)}/oauth`, "POST", {});
}

export async function testMcpServerRequest(orgId: string, payload: { manual?: boolean; id?: string; url?: string; auth?: unknown }) {
  return sendJson(`/api/orgs/${orgId}/mcp-servers/test`, "POST", payload);
}

export function personalContextRequest(orgId: string, edit?: { instructions: string; revision: string | null }) {
  return sendJson(`/api/orgs/${orgId}/personal-context`, edit ? "PUT" : "GET", edit);
}

export async function fetchOrgSkills(orgId: string) {
  return getJson(`/api/orgs/${orgId}/skills`);
}

/** The names web chat completes and highlights after a slash. */
export async function fetchOrgSkillCommands(orgId: string) {
  return getJson(`/api/orgs/${orgId}/skill-commands`);
}

export async function fetchOrgSkill(orgId: string, name: string) {
  return getJson(`/api/orgs/${orgId}/skills/${encodeURIComponent(name)}`);
}

export function fetchMySkillSubmissions(orgId: string, id?: string, signal?: AbortSignal) {
  const query = id ? "?id=" + encodeURIComponent(id) : "";
  return send(`/api/orgs/${orgId}/skill-submissions/mine${query}`, { method: "GET", signal });
}

export function fetchSkillSubmissions(orgId: string) {
  return getJson(`/api/orgs/${orgId}/skill-submissions`);
}

export function fetchSkillSubmission(orgId: string, id: string) {
  return getJson(`/api/orgs/${orgId}/skill-submissions/${encodeURIComponent(id)}`);
}

const DOC_REQUEST_API = "/eve/v1/doc-access/decision";

export const docRequestUrl = ({ docId, memberId }: DocAccessRequest) => `${DOC_REQUEST_API}?${new URLSearchParams({ doc: docId, member: memberId })}`;

export function fetchDocRequest(request: DocAccessRequest) {
  return getJson(docRequestUrl(request));
}

export function sendDocRequestAnswer(request: DocAccessRequest, decision: "allow" | "decline") {
  return sendJson(DOC_REQUEST_API, "POST", { ...request, decision });
}

export function skillSubmissionExportUrl(orgId: string, id: string) {
  return `/api/orgs/${orgId}/skill-submissions/${encodeURIComponent(id)}/export`;
}

export function managedSkillUrl(orgId: string, name: string) {
  return `/api/orgs/${orgId}/managed-skills/${encodeURIComponent(name)}`;
}

export function changeManagedSkill(orgId: string, name: string, action: { enabled: boolean } | { target: string }) {
  return sendJson(managedSkillUrl(orgId, name), "POST", action);
}

/** The address of one file of a skill folder; with `download`, the response is an attachment. */
export function orgSkillFileUrl(orgId: string, name: string, path: string, download = false): string {
  const query = new URLSearchParams({ path, ...(download ? { download: "1" } : {}) });
  return `/api/orgs/${orgId}/skills/${encodeURIComponent(name)}/file?${query.toString()}`;
}

/** The address of `<name>.zip`, the skill's folder under `<name>/`. Any member may download it. */
export function orgSkillExportUrl(orgId: string, name: string): string {
  return `/api/orgs/${orgId}/skills/${encodeURIComponent(name)}/export`;
}

/**
 * One file of a skill folder as the editor needs it. `text` is null for a file that is not text; `etag` is what
 * `saveSkillFile` takes back. A failed read is `{ status, error }` with the API's error code (`NETWORK_ERROR` when nothing came back).
 */
export async function fetchOrgSkillFile(
  orgId: string,
  name: string,
  path: string,
  signal?: AbortSignal,
): Promise<{ status: number; text: string | null; etag: string | null; error?: string }> {
  return fetchSkillFile(orgSkillFileUrl(orgId, name, path), signal);
}

export async function fetchSkillFile(url: string, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", signal });
  } catch {
    return { status: 0, text: null, etag: null, error: "NETWORK_ERROR" };
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return { status: res.status, text: null, etag: null, error: typeof body?.error === "string" ? body.error : `HTTP ${res.status}` };
  }
  const isText = (res.headers.get("content-type") ?? "").startsWith("text/plain");
  try {
    return { status: res.status, text: isText ? await res.text() : null, etag: res.headers.get("etag") };
  } catch {
    // The connection can also drop after the headers, while the text is still arriving.
    return { status: 0, text: null, etag: null, error: "NETWORK_ERROR" };
  }
}

/**
 * Saves one text file of a skill (an admin). `etag` is the one `fetchOrgSkillFile` returned, so a file changed meanwhile is
 * refused: 200 `{ etag }` (the new one), 409 `{ error: "conflict" }`, 400 `{ error: "invalid_skill_file", reason }` for a
 * `SKILL.md` that would no longer be a skill, 413 `{ error: "too_large" }`, 403 `{ error: "forbidden_role" }`, 404 `{ error: "not_found" }`.
 * After a 200 call `useInvalidateSkills` so the list and the skill's page show the change.
 */
export async function saveSkillFile(orgId: string, name: string, path: string, content: string, etag: string) {
  return sendJson(orgSkillFileUrl(orgId, name, path), "PUT", { content, etag });
}

/**
 * Turns a skill off or on (an admin). Off keeps its files; Waka does not get the skill. 200 `{ enabled }`, 403 `{ error: "forbidden_role" }`,
 * 404 `{ error: "not_found" }`. After a 200 call `useInvalidateSkills`.
 */
export async function setSkillEnabled(orgId: string, name: string, enabled: boolean) {
  return sendJson(`/api/orgs/${orgId}/skills/${encodeURIComponent(name)}`, "PATCH", { enabled });
}

/** Deletes a skill's folder and every file in it (an admin). 200 `{ ok: true }`, 403 `{ error: "forbidden_role" }`, 404 `{ error: "not_found" }`. */
export async function deleteSkill(orgId: string, name: string) {
  return sendJson(`/api/orgs/${orgId}/skills/${encodeURIComponent(name)}`, "DELETE");
}

/** What an upload to `importSkill` is: a ZIP, or the files of a folder the person picked (each named by its path inside the folder). */
export type SkillImportSource = { zip: File } | { files: File[] } | { github: string; commit?: string; directory?: string };

/**
 * Adds a skill from an upload (an admin). With `dryRun` it only checks and describes the upload. 200 is
 * `{ name, description, files: [{ path, size }], skipped }`; a refused upload is `{ error, reason?, name? }`: 400 `invalid_input` /
 * `invalid_skill_file` / `name_reserved`, 409 `skill_exists`, 413 `too_large`, 403 `forbidden_role`, 500 `import_failed`.
 * After a real 200 call `useInvalidateSkills`.
 */
export async function importSkill(orgId: string, source: SkillImportSource, options: { dryRun?: boolean; overwrite?: boolean; entryPoint?: "plugin_preview" } = {}) {
  const form = new FormData();
  if (options.overwrite) form.append("overwrite", "1");
  if ("github" in source) {
    form.append("github", source.github);
    if (source.commit) form.append("commit", source.commit);
    if (source.directory !== undefined) form.append("directory", source.directory);
  } else if ("zip" in source) form.append("zip", source.zip, source.zip.name || "skill.zip");
  else {
    // A picked folder's files carry their path in webkitRelativePath (the folder's own name first); a File's name is only its last part.
    for (const file of source.files) form.append("file", file, file.webkitRelativePath || file.name);
  }
  const query = new URLSearchParams();
  if (options.dryRun) query.set("dryRun", "1");
  if (options.entryPoint) query.set("entry", options.entryPoint);
  return send(`/api/orgs/${orgId}/skills/import${query.size ? "?" + query : ""}`, { method: "POST", body: form });
}

export async function fetchOrgMembers(orgId: string) {
  return getJson(`/api/orgs/${orgId}/members`);
}

/** Admins only. `department` is the one the page shows: 409 when the member changed it since. */
export async function confirmMemberDepartment(orgId: string, memberId: string, department: string, confirmed: boolean) {
  return sendJson(`/api/orgs/${orgId}/members/${encodeURIComponent(memberId)}/department`, "PATCH", { department, confirmed });
}

export async function fetchMemberChatApps(orgId: string) {
  return getJson(`/api/orgs/${orgId}/members/chat-apps`);
}

export async function fetchInviteLink(orgId: string) {
  return getJson(`/api/orgs/${orgId}/invite-link`);
}

export async function resetInviteLink(orgId: string) {
  return sendJson(`/api/orgs/${orgId}/invite-link`, "POST");
}

export async function disableInviteLink(orgId: string) {
  return sendJson(`/api/orgs/${orgId}/invite-link`, "DELETE");
}

type BatchInviteResponseRow = {
  email: string;
  id: string | null;
  error: { code?: string; status?: number; message?: string } | null;
};

/** Invite up to INVITE_BATCH_MAX email addresses in one request. */
export async function batchInviteOrgMembers(orgId: string, payload: { emails: string[]; role: "admin" | "member" }) {
  return sendJson(`/api/orgs/${orgId}/invitations/batch`, "POST", payload) as Promise<{
    status: number;
    body: { results?: BatchInviteResponseRow[]; error?: unknown; code?: unknown; max?: unknown };
  }>;
}

/** `replace` swaps the team's saved application; accounts authorized through the old one must reconnect. */
export async function saveConnectorOAuthApplication(orgId: string, service: string, input: Omit<CustomOAuthClient, "redirectUri"> & { scopes: string[] }, replace = false) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/oauth-application`, replace ? "PUT" : "POST", input);
}

export async function removeConnectorOAuthApplication(orgId: string, service: string) {
  return sendJson(`/api/orgs/${orgId}/connectors/${encodeURIComponent(service)}/oauth-application`, "DELETE");
}

export async function previewOrgPromotion(orgId: string, input: PromotionInput) {
  const { status, body } = await sendJson(`/api/orgs/${orgId}/billing/promotion`, "POST", input);
  return status === 200 && Array.isArray(body.plans) ? body as PromotionQuote : String(body.error ?? "unavailable");
}

/** Billing writes (admins): a one-time top-up and the automatic top-up or reminder settings. */
export async function buyOrgTopUp(orgId: string, amountMicros: string, priceId?: string, idempotencyKey?: string) {
  return sendJson(`/api/orgs/${orgId}/billing/top-up`, "POST", { amountMicros, priceId, idempotencyKey });
}

export async function saveOrgAutoTopUp(
  orgId: string,
  settings: { mode: "card" | "reminder"; amountMicros: string; thresholdMicros: string; periodLimitMicros: string } | { off: true },
) {
  return sendJson(`/api/orgs/${orgId}/billing/auto-top-up`, "PUT", settings);
}

/** A member asks the team's admins for more credits. */
export async function requestOrgCredits(orgId: string) {
  return sendJson(`/api/orgs/${orgId}/billing/credit-request`, "POST");
}
