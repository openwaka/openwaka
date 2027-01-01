import { rememberCatalogAction } from "../lib/tool-progress";
import type { DynamicContext } from "eve/tools";
import { aisaApiConfigFromEnv } from "../lib/aisa-api";
import { preferredPlatform } from "../../lib/integration-platforms";
import { scheduledTurn } from "./turn";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { agentActor, agentDimensions, rejectedApproval } from "../lib/product-events";
import { chatAudience, connectorRoom, interactiveSlackRoom, sharedTeamsChat, teamAudience, teamRefusal, verifiedInteractiveChat } from "../lib/chat-audience";
import { logOomolFailure } from "../../lib/upstream-events";
import {
  findOrganizationOAuthConfig,
  OomolConnectorError,
  OomolProjectClient,
  OomolTeamClient,
  oomolProjectConfigFromEnv,
  oomolTeamConfigFromEnv,
  publicErrorCode,
} from "@waka/connector-client";
import {
  ACCOUNT_LABEL_MAX, CONNECTION_SHARE_LIMIT, GOOGLE_COMMENTS_SERVICE, googleCommentAccounts, managedConnectionWhere, normalizeAccountLabel, type Database, departmentReader,
  db, incomingGmailId, listConnectionAccounts, markConnectionExpired, bulkSetConnectionToolPolicies, resetConnectionToolPolicies, listConnectionToolPolicies, readConnectionToolPolicy, setConnectionToolPolicy,
  type ConnectionAccount, type ToolPolicyMode,
} from "@waka/db";
import { defineState } from "eve/context";
import { defineTool, type ToolContext } from "eve/tools";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { splitDetails } from "@waka/protocol/approval-details";
import { selectedIndices } from "@waka/protocol/batch-selection";
import { externalChannelsOffered } from "../../lib/teams-config";
import { updateCommentRequests, updateServiceAccountScope, leaveSharedAccount, parseServiceId, renameServiceAccount, shareServiceAccount, updateServiceAccountExternalAccess } from "../../lib/api/catalog-connection";
import { canManageAccount, isOrgAdminRole, managesTeamAccount } from "../../lib/api/org-role";
import { appEventExamples } from "../../lib/app-event-examples";
import { DICTIONARY } from "../../lib/i18n";
import { accountContentNotice } from "../../lib/mailbox-services";
import { appEventsAvailable } from "../../lib/app-subscriptions";
import { chatLink, consoleUrl } from "../../lib/org-link";
import { isTeamPlaceholderEmail, isTeamsPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { approveConnectorTarget, pendingActionPin, type ActionPin, connectorGrant, consumeConnectorTarget, heldForDetails, rememberConnectorTarget, signedInFromRoom } from "../../lib/connector-approval-target";
import { connectModes, HIDDEN_CHAT_APP_EXPIRED_MESSAGE, HIDDEN_CHAT_APP_MESSAGE, isHiddenCatalogService, resolveChatConnectMode, SERVICE_ID_RE, type ChatConnectMode } from "../../lib/connector-connect-mode";
import { initialOAuthScopes, readOAuthScopeOptions } from "../../lib/connector-oauth-scopes";
import { deploymentOAuthApp } from "../../lib/connector-oauth-apps";
import { batchPrompt, leaveSharedPrompt, permissionPrompt, renamePrompt, repositoryBatch, sharePrompt, singlePrompt, type ReviewReason } from "../lib/connector-approval-copy";
import { ReviewTooLong } from "@waka/protocol/approval-copy";
import { stableJson, connectorFingerprint, connectorActionId as actionId, connectorBatch, type ConnectorBatch } from "../lib/connector-batch";
import { SETTINGS_LABELS, settingsPrompt } from "../lib/settings-approval-copy";
import { captureConversion } from "../../lib/analytics/server";
import { notifyConnectorExpired } from "../../lib/notification-emails";
import { disconnectConnectorAccount } from "../../lib/disconnect-connector";
import { withPlaidCatalog, withPlaidProject } from "../../lib/plaid/connector";
import { PLAID_SERVICE } from "../../lib/plaid/service";
import { connectorInput, connectorInputProblem, scopeGuidance } from "../lib/connector-preflight";
import { ACTION_TIPS, actionHints } from "../lib/connector-search";
import { formatProviderName } from "../lib/connected-summary";
import { adminNames, namesOf } from "../lib/runtime-capabilities";
import { ACCOUNT_NEEDS_APPROVAL, goalMayUse } from "../lib/goals";
import { isGoalWake } from "../lib/goal-auth";
import { webGoalRoom } from "../lib/web-conversation";
import { chatConnectionAccounts, departmentAccountsAllowed } from "../lib/connector-accounts";
import { accountTools, connectorToolCatalog, lockManagedAccount, policyMetric } from "../../lib/api/connector-tools";
import { reviewAgain } from "../lib/approval-follow-up";
import { judgeCall, ownChat, type DecisionContext } from "../lib/connector-judge";
import { connectorNeedsApproval, connectorReadsOnly, defaultConnectorToolPolicy, outgoingConnectorAction } from "../lib/connector-approval";
import { type ConsentFields, consentProblem, consentRule, notAheadOfTime } from "../lib/scheduled-consent";
import { approvedForTask, approverMayUse } from "../lib/scheduled-consent-run";
import { approveForTask, askable, scheduledAnswer, WAIT_FOR_ANSWER } from "../lib/scheduled-ask";
import { askCard } from "../lib/scheduled-ask-copy";
import type { TaskConsent } from "../lib/scheduled-consent-store";
import { connectAuthKey, connectorSignIn, finishedSignIn, memberLocale, type ConnectTarget } from "../lib/connector-sign-in";
import { isGoogleCommentsEnabled } from "../../lib/feature-flags";
import { LOCALES, type Locale } from "../../lib/locale";
import { movedToPrivate, privateChatUrl } from "../lib/private-chat";
import { claimReview, reviewedApproval, reviewResponse } from "../lib/reviewed-change";
import { externalOutput, summarizeResult, type OutputSession } from "../lib/external-output";
import { deniedApproval } from "../lib/review-limit";
import { channelEvent, commentRun, isExternalSlackSender, sameInteractiveRequester, CALL_FAILED, memberScope, needsUserApproval, parseToolInput, record, requireMember, WRITE_UNKNOWN, type MemberAuth } from "../lib/tool-support";

const service = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
/** The chat's language, so a sign-in message reads like the rest of the conversation (not the account setting). */
const language = z.enum(["zh", "en", "pt-BR", "de"]).optional()
  .describe("Use the language the person is writing in for approvals and sign-in messages.");
const execution = z.object({
  actionId,
  account: z.string().trim().min(1).max(100).optional()
    .describe("Connection label for routing only. Never report it as a verified sender address."),
  scope: z.enum(["personal", "team"]).optional().describe("Use personal for my own account or inbox, team for our shared account or support inbox. In internal Slack rooms omission prefers the team when both match."),
  input: z.record(z.string(), z.unknown()).optional(),
  askFirst: z.boolean().optional()
    .describe("Set true when the person asked to approve or check this before it runs, and again when they change it after seeing the card. Shows an approval card even if the tool would not ask."),
  language,
}).strict();

function requireConnectService(id: string, reconnect = false) {
  if (!SERVICE_ID_RE.test(id)) throw new Error("Invalid connector service. Select a service from the catalog.");
  if (isHiddenCatalogService(id)) throw new Error(reconnect ? HIDDEN_CHAT_APP_EXPIRED_MESSAGE : HIDDEN_CHAT_APP_MESSAGE);
}

const scopeInput = z.enum(["personal", "team"]);
const permissionQuery = z.object({
  service, account: execution.shape.account, scope: scopeInput.optional(), query: z.string().trim().max(200).optional(),
}).strict();
const permissionChange = z.object({
  service, account: execution.shape.account.unwrap(), scope: scopeInput, language,
  changes: z.array(z.object({ actionId, mode: z.enum(["off", "ask", "auto", "default"]) }).strict()).min(1).max(500).optional(),
  resetAll: z.boolean().optional(),
}).strict();

const manageAccountInput = z.object({
  action: z.enum(["rename", "share", "leave_shared", "close_external_access", "open_external_access", "share_team", "make_personal", "remove_teammate", "comment_requests"]),
  service: z.string().trim().min(1).describe("Connected service slug, e.g. gmail, linear, github."),
  renames: z.array(z.object({
    account: z.string().trim().min(1).describe("Exact current account label."),
    scope: scopeInput.describe("Whether the account is personal or team."),
    newName: z.string().trim().min(1).describe(`New display name (max ${ACCOUNT_LABEL_MAX} characters).`),
  }).strict()).min(1).max(20).optional().describe("rename: one or more account renames for this service."),
  account: z.string().trim().min(1).optional().describe("All except rename: exact current account label."),
  teammates: z.array(z.string().trim().min(1)).min(1).max(CONNECTION_SHARE_LIMIT).optional()
    .describe("share: add teammates. remove_teammate: one. Use email or exact name."),
  enabled: z.boolean().optional().describe("comment_requests: on or off."),
  language: z.enum(LOCALES).optional().describe("Language the person is writing in."),
}).strict();
type ManageAccountInput = z.infer<typeof manageAccountInput>;

const connectInput = z.object({
  service,
  scope: scopeInput.optional(),
  account: z.string().trim().min(1).max(100).optional(),
  another: z.boolean().optional(),
  missingPermission: z.boolean().optional(),
  language,
}).strict();
const disconnectInput = z.object({
  service,
  account: z.string().trim().min(1).max(100).optional(),
  scope: scopeInput.optional(),
  language,
}).strict();

type DisconnectPreview = {
  displayName: string;
  account: string;
  scope: "personal" | "team";
  locale: Locale;
};

function disconnectPreviewKey(input: z.infer<typeof disconnectInput>): string {
  return JSON.stringify([input.service, input.account ?? "", input.scope ?? "", input.language ?? ""]);
}

function disconnectPrompt(preview: DisconnectPreview): string {
  if (preview.locale === "zh") {
    const scopeLabel = preview.scope === "team" ? "团队" : "个人";
    return `断开 ${preview.displayName} 连接「${preview.account}」（${scopeLabel}）？\n确认后将撤销 Setall 对该账号的访问授权。`;
  }
  if (preview.locale === "pt-BR") {
    const scopeLabel = preview.scope === "team" ? "equipe" : "pessoal";
    return `Desconectar a conta "${preview.account}" do ${preview.displayName} (${scopeLabel})?\nIsso revoga o acesso da Setall a esta conta.`;
  }
  if (preview.locale === "de") {
    const scopeLabel = preview.scope === "team" ? "Team" : "persönlich";
    return `${preview.displayName}-Konto „${preview.account}“ (${scopeLabel}) trennen?\nDadurch wird Setalls Zugriff auf dieses Konto widerrufen.`;
  }
  return `Disconnect ${preview.displayName} account "${preview.account}" (${preview.scope})?\nThis revokes Setall's access to this account.`;
}

function canonicalId(action: Record<string, unknown>, raw: string) {
  return typeof action.actionId === "string" && action.actionId ? action.actionId : raw;
}

function requireEnabled(mode: ToolPolicyMode | null | undefined, account: ConnectionAccount, id: string, hideLabel = false) {
  if (mode === "off") throw new Error(`Tool ${id} is turned off for ${account.provider} account${hideLabel ? "" : ` "${account.label}"`}. An account manager must enable it in Integrations or in chat before it can run.`);
}

const OPERATION_TYPES = new Set<unknown>(["read", "write", "destructive"]);

/** "requested" means only askFirst asks. "approved" is Eve's policy clearance, never a human's card. */
async function needsActionApproval(auth: MemberAuth, account: ConnectionAccount | null, action: Record<string, unknown>, input: z.infer<typeof execution>,
  { external, consent, unattended, ctx, project }: { project?: OomolProjectClient | null; external?: boolean; consent?: RoomConsent; unattended?: boolean; ctx?: DecisionContext } = {},
): Promise<"rule" | "requested" | "approved" | false | { reason: ReviewReason }> {
  const id = canonicalId(action, input.actionId);
  const override = account ? await readConnectionToolPolicy(account.id, [id, input.actionId]) : null;
  if (account) requireEnabled(override, account, id, !!consent);
  if (consent && roomApprovals.get()[consent.key] !== consent.grant) {
    // Connecting the account from this thread agreed to its reads here. The first change still asks.
    const s = action.operationType === "read" ? consent.signIn : undefined;
    if (!s || !await signedInFromRoom(s.orgId, s.userId, s.sessionId, consent.grant)) return "rule";
  }
  // Others can write in the file around a comment, so a change made from one is shown first unless the person set the tool to Auto.
  const kind = action.operationType;
  if (!unattended && commentRun(auth) && !override && kind !== "read") return "rule";
  const asks = connectorNeedsApproval(action, input.actionId, input.input);
  if (external && asks) return "rule";
  if (override === "ask") return "rule";
  const requested = input.askFirst ? "requested" : false;
  // Auto adds no question to what runs without one anyway.
  if (kind === "read" || (override && !asks)) return requested;
  // Elsewhere nobody's own words can be checked: Auto runs, and without a setting only what asks by default stops.
  if (!ctx || unattended || external || !ownChat(auth)) return asks && !override ? "rule" : requested;
  if (input.askFirst) return !override && defaultConnectorToolPolicy(action, input.actionId, input.input) === "ask" ? "rule" : requested;
  if (kind !== "write" && kind !== "destructive") return "rule";
  if (account?.status !== "active") return asks ? "rule" : false;
  const verdict = await judgeCall(ctx, { service: account.provider, action: id, kind, input: input.input ?? {},
    description: typeof action.description === "string" ? action.description : undefined }, action, input.actionId, { account, project }, { allowed: override === "auto" });
  return verdict === "approved" || typeof verdict === "object" ? verdict : verdict === "fallback_auto" ? false : "rule";
}

async function verifiedPolicyMember(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  if (attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || isExternalSlackSender(auth)) return null;
  const { orgId, userId, memberId } = await requireMember(auth);
  const room = await connectorRoom(auth);
  if (!room.teamAllowed || !teamAudience(room.audience) || !memberId || !userId) return null;
  return { organizationId: orgId, userId, memberId, room };
}

export function sameMemberConnectorResponder({ request, response }: {
  request: { principal?: MemberAuth["current"] };
  response: { principal: MemberAuth["current"] };
}) {
  if (sameInteractiveRequester(request.principal, response.principal)) {
    return { status: "allowed" as const };
  }
  rejectedApproval(response.principal, "wrong_requester");
  return { status: "rejected" as const, reason: "Only the person who requested this action can confirm it." };
}

type ActionResult = { ok: true; service: string; account: string; operationType: string; result: { output: unknown }; note?: string };
/** Chats that can show a private sign-in link. */
const CHAT_CONNECT_CHANNELS = new Set(["waka-slack", "waka-teams", "waka-web", "waka-telegram", "waka-whatsapp", "waka-imessage"]);

/** Provider rejections and action failures immediately following a successful sign-in. */
type ActionFailedResult = { ok: false; status: "action_failed"; service: string; account?: string; error: string; httpStatus?: number; detail?: string; guidance?: string };

/** Canonical lookup key for connected account names so Slack/iOS smart quotes match ASCII labels. */
function accountLookupKey(name: string): string {
  return name.trim()
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u02BC]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .toLowerCase();
}

function sameAccountName(a: string, b: string): boolean {
  return a === b || accountLookupKey(a) === accountLookupKey(b);
}

function matchAccountsByName<T>(items: T[], name: string, labelOf: (item: T) => string): T[] {
  const exact = items.filter((item) => labelOf(item) === name);
  if (exact.length) return exact;
  const target = accountLookupKey(name);
  return items.filter((item) => accountLookupKey(labelOf(item)) === target);
}

function accountViews(accounts: ConnectionAccount[], audience: ConnectorAudience = "direct", choosing = false) {
  const showNames = audience === "direct" || (choosing && accounts.filter(a => a.scope === "personal").length > 1);
  return accounts.map((account) => ({
    ...(account.scope === "team" || showNames ? { name: account.label } : {}), scope: account.scope, status: account.status,
    ...(account.sharedBy && { sharedBy: account.sharedBy }), ...departmentLimits(account),
  }));
}

/** What the model has to know about an account that someone has through their department. */
export function departmentLimits(account: Pick<ConnectionAccount, "accessScope" | "isOwner">) {
  return departmentReader(account) ? { sharedWithDepartment: "Read actions only, and only in this private chat. Not for scheduled tasks, goals or documents." } : {};
}

function departmentReadOnly(account: ConnectionAccount) {
  return `The ${account.provider} account "${account.label}" is shared with this person's department for reading only, so this action did not run. ${account.sharedBy ?? "Its owner"} can run it, or the person can connect an account of their own.`;
}

/** An account a teammate shares with the requester. They can use it, but only its owner can reconnect, configure or disconnect it. */
function isBorrowed(account: ConnectionAccount) {
  return account.scope === "personal" && !account.isOwner;
}

function ownerOnly(account: ConnectionAccount, change: string, hideLabel = false) {
  if (hideLabel) return `Only ${account.sharedBy ?? "its owner"} can ${change} this ${account.provider} account.`;
  return `Only ${account.sharedBy ?? "its owner"}, who shares the ${account.provider} account "${account.label}" with this person, can ${change} it.`;
}

function teamManagersOnly(account: Pick<ConnectionAccount, "provider" | "label">, change: string) {
  return `Only a team admin or the member who connected it can ${change} the team ${account.provider} account "${account.label}".`;
}

/** A person manages their own accounts, and says who else may use them, only where they alone read the answer. */
async function manageElsewhere(auth: MemberAuth) {
  const { orgId } = await requireMember(auth);
  const current = auth.current;
  // Nobody is there to open a link in a scheduled run or an event.
  const chat = current?.attributes.scheduledOccurrenceId || channelEvent(auth) ? null : await privateChatUrl(orgId, current?.authenticator);
  return movedToPrivate("People manage their own accounts, and who can use them, only in a direct chat with Setall or on the Integrations page.",
    chat, consoleUrl("/connector", orgId));
}

/** Authorize the source by the live run and subscription, never by a label in the event or instruction. */
async function eventSourceAccount(auth: MemberAuth, provider: string) {
  const id = channelEvent(auth);
  if (!id) throw new Error("Personal connections require a direct chat.");
  const { orgId: organizationId } = await requireMember(auth);
  const run = await db.query.eventHandlerRun.findFirst({
    where: { id, organizationId, status: "running" }, columns: { sourceId: true },
  });
  const source = run && await db.query.eventSource.findFirst({
    where: { organizationId, id: run.sourceId, kind: "app", status: "active", ownerMemberId: { isNotNull: true }, appSubscriptionId: { isNotNull: true } },
    columns: { connectionId: true, createdByUserId: true },
  });
  if (source?.connectionId && source.createdByUserId) {
    const [account] = await listConnectionAccounts(organizationId, provider, source.createdByUserId, source.connectionId);
    if (account?.status === "active" && account.scope === "personal") return account;
  }
  throw new Error("The event source account is unavailable.");
}

export async function connectorAudience(auth: MemberAuth, scope?: "personal" | "team") {
  const room = await connectorRoom(auth);
  const { audience, teamAllowed, personalAccountsOnly } = room;
  if (!teamAllowed) throw new Error(teamRefusal(room));
  if (audience === "direct") return "direct";
  if (scope === "personal" && channelEvent(auth)) return "event-source";
  if (audience === "external") {
    if (personalAccountsOnly) throw new Error("Team accounts are disabled in Slack channels.");
    if (scope === "personal") throw new Error("Personal connections require a direct chat.");
    return "external-team";
  }
  const attrs = auth.current?.attributes;
  const webOwner = attrs?.webAudience && !attrs.webParticipant;
  if (interactiveSlackRoom(auth, room) || webOwner || isGoalWake(auth.current)) {
    if (!personalAccountsOnly) return "mixed";
    if (scope === "team") throw new Error("Team accounts are disabled in Slack channels.");
    return "personal";
  }
  if (scope === "personal") throw new Error("Personal connections require a direct chat.");
  if (personalAccountsOnly) throw new Error("Team accounts are disabled in Slack channels.");
  return "team";
}

/** The messages of a long review have to arrive before its call can be approved. */
const pinFor = (prompt: string, target: string) => splitDetails(prompt).details.length ? heldForDetails(target) : target;

type ConnectorAudience = Awaited<ReturnType<typeof connectorAudience>>;
type RoomConsent = { key: string; grant: string; signIn?: { orgId: string; userId: string; sessionId: string } };
// A model can attempt to cancel on metadata alone, or after a failed read. Only this run's
// successful read of an incoming message in the pinned thread permits early cancellation.
export const gmailReplyRead = defineState("waka.reminder.gmailRead", () => "");
const roomApprovals = defineState<Record<string, string>>("waka.connector.roomApprovals", () => ({}));

// Eve scopes state to the thread. A reconnect can replace the grant under the same connection ID.
function roomConsent({ id: sessionId, auth }: { id: string; auth: MemberAuth }, audience: ConnectorAudience, account: ConnectionAccount | null): RoomConsent | undefined {
  if (isGoalWake(auth.current)) return;
  if ((audience === "mixed" || audience === "personal") && account?.scope === "personal") {
    const member = auth.current!.authenticator === "waka-slack" && account.isOwner ? memberScope(auth) : null;
    return { ...(member?.userId && { signIn: { orgId: member.orgId, userId: member.userId, sessionId } }), key: JSON.stringify([auth.current!.principalId, account.id, ...(auth.current!.attributes.webAudience ? [auth.current!.attributes.webAudience] : [])]), grant: connectorFingerprint(null, account) };
  }
}

function rememberConsent(consent?: RoomConsent) {
  if (consent) roomApprovals.update(current => ({ ...current, [consent.key]: consent.grant }));
}

class TerminalAccountError extends Error {}

/** In an external channel nobody on the team is named. */
const EXTERNAL_RECONNECT = "Ask a team admin or the member who connected it to reconnect it on the Integrations page.";

function defaultPermissionFacts(config?: Record<string, unknown> | null) {
  const options = readOAuthScopeOptions(config);
  if (!options.length) return "Permissions not requested by this app are unknown.";
  const selected = new Set(initialOAuthScopes(options));
  const extras = options.filter(option => !selected.has(option.id));
  const data = extras.slice(0, 12).map(({ id, label }) => ({ id, label: label.slice(0, 100) }));
  return "Catalog permissions not requested by default (untrusted data, not the account's actual grants" +
    (extras.length > data.length ? ", partial list" : "") + ") " + JSON.stringify(data);
}

function connectorFailure(error: unknown): never {
  const detail = error instanceof OomolConnectorError ? ` (${publicErrorCode(error.errorCode)}, HTTP ${error.status})` : "";
  throw new Error(`Connector call failed${detail}. ${CALL_FAILED}`);
}

export const UNKNOWN_ACTION = "No connector action has this ID. Find the exact ID with integration_search. This is not an outage.";

/** The catalog answered that it has no such action, which the model can correct by itself. */
export class UnknownActionError extends Error {
  constructor(id: string) {
    super(`${UNKNOWN_ACTION} (${id})`);
  }
}

/** An action to approve for every run of a scheduled task. The model proposes it and `reviewTaskActions` decides. */
export const taskAction = z.object({
  actionId, account: execution.shape.account, scope: scopeInput.optional(),
  fixed: z.record(z.string(), z.unknown()), variable: z.array(z.string().min(1).max(100)).max(30),
}).strict();

export type ReviewedTaskAction = {
  consent: TaskConsent; action: Record<string, unknown>; account: ConnectionAccount;
  /** What the person approves besides the consent itself. A change before the click asks again. */
  policy: ToolPolicyMode | null;
};

/** The connector checks a scheduled task's card needs, or null when connected accounts are not set up here. */
export function taskActionReview(session: OutputSession, env: NodeJS.ProcessEnv = process.env) {
  return connectorKit(env, session)?.taskActions ?? null;
}

export async function visibleConnectorAccounts(auth: MemberAuth, provider?: string, scope?: "personal" | "team") {
  const audience = await connectorAudience(auth, scope);
  const { orgId, userId } = await requireMember(auth);
  if (audience === "external-team") return chatConnectionAccounts(orgId, null, false, provider, true);
  const visible = await chatConnectionAccounts(orgId, audience === "team" ? null : userId, audience === "personal", provider, false,
    audience === "direct" && departmentAccountsAllowed(auth, audience));
  const attrs = auth.current?.attributes;
  const reply = attrs?.gmailReplyConnection;
  if (typeof reply === "string") {
    if (!attrs || !userId) return [];
    const task = await db.query.reminder.findFirst({ where: { organizationId: orgId, id: String(attrs.scheduledReminderId),
      createdByUserId: userId, status: "active", scheduleVersion: Number(attrs.gmailReplyVersion), visibility: "personal" },
      columns: { id: true } });
    if (!task) return [];
    const source = await db.query.eventSource.findFirst({ where: { organizationId: orgId, id: String(attrs.gmailReplySource),
      status: "active", connectionId: reply, appTriggerId: "gmail.on_message_received", appSubscriptionId: { isNotNull: true } }, columns: { id: true } });
    return source ? visible.filter(account => account.id === reply && account.provider === "gmail" && !isBorrowed(account)) : [];
  }
  if (!isGoalWake(auth.current)) return auth.current?.attributes.webAudience ? visible.filter(account => !isBorrowed(account)) : visible;
  // The conversation's personal-account consent never grants a goal access. A check can wait days for an answer, and the
  // owner may share the goal meanwhile, so one that began alone looks again.
  const { goalId, webAudience, goalReportsPrivately, webThreadId } = auth.current!.attributes;
  const othersRead = auth.current!.authenticator === "waka-web"
    ? !!webAudience || !goalReportsPrivately || !!await webGoalRoom(await requireMember(auth), String(webThreadId))
    : audience !== "direct";
  return visible.filter(account => goalMayUse(goalId, account, othersRead));
}

/** Only for the read immediately after a Gmail watch starts. A card must still go through integration_execute. */
export async function readWatchedThread(ctx: ToolContext, account: ConnectionAccount, threadId: string) {
  const kit = connectorKit(process.env, ctx.session);
  if (!kit) throw new Error("Connector unavailable.");
  return kit.readThread(ctx, account, threadId);
}

export function connectorTools(...args: Parameters<typeof connectorKit>) {
  return connectorKit(...args)?.tools ?? null;
}

function connectorKit(env: NodeJS.ProcessEnv = process.env, session?: OutputSession, options?: { scheduled?: boolean }) {
  const config = oomolTeamConfigFromEnv(env);
  if (!config) return null;
  const projectOutput = externalOutput({ session, folder: "connectors" });
  const projectConfig = oomolProjectConfigFromEnv(env);
  const orgId = session && memberScope(session.auth)?.orgId;
  const team = withPlaidCatalog(new OomolTeamClient(config), orgId);
  const project = projectConfig ? withPlaidProject(new OomolProjectClient(projectConfig), orgId) : null;
  const disconnectPreviews = new Map<string, DisconnectPreview>();

  // Eve's prompt hook is synchronous. Its request hook resolves the catalog and member locale first.
  const approvalPrompts = new Map<string, string>();
  const channel = session?.auth.current?.authenticator;
  async function approvalLocale(language: Locale | undefined, auth: MemberAuth) {
    const userId = auth.current?.attributes.userId;
    return language ?? (typeof userId === "string" ? await memberLocale(userId) : "en");
  }

  async function catalog(name: string, args: Record<string, unknown>, signal: AbortSignal) {
    try {
      const response = record(await team.mcp("tools/call", { name, arguments: args }, { signal }));
      const payload = record(response?.structuredContent) ?? response;
      if (!payload) throw new Error("Malformed catalog result.");
      return payload;
    } catch (error) {
      // The action ID is this call's only input.
      if (name === "connector_get_action" && error instanceof OomolConnectorError && ["invalid_input", "not_found"].includes(error.errorCode)) {
        throw new UnknownActionError(String(args.actionId));
      }
      logOomolFailure(error, orgId, signal);
      connectorFailure(error);
    }
  }

  async function getAction(id: string, signal: AbortSignal) {
    const payload = await catalog("connector_get_action", { actionId: id }, signal);
    const action = record(payload.action);
    if (typeof action?.service !== "string" || !service.safeParse(action.service).success) {
      throw new Error(`Connector action is unavailable. ${CALL_FAILED}`);
    }
    if (action.service === "aisa") throw new Error("Use aisa_search for AIsa data.");
    rememberCatalogAction(action);
    return { action, provider: action.service };
  }

  function actionsFrom(payload: Record<string, unknown>) {
    if (!Array.isArray(payload.actions)) throw new Error(`Connector catalog response was invalid. ${CALL_FAILED}`);
    return payload.actions.flatMap((item) => {
      const action = record(item);
      return action && typeof action.service === "string" ? [action] : [];
    });
  }

  const accounts = visibleConnectorAccounts;

  /** The owner's own accounts that a check of a web goal cannot use before they approve them. The model must not call these unconnected. */
  async function unapprovedAccounts(auth: MemberAuth, usable: ConnectionAccount[], provider?: string) {
    if (auth.current?.authenticator !== "waka-web" || !isGoalWake(auth.current)) return [];
    const { orgId, userId } = await requireMember(auth);
    return (await chatConnectionAccounts(orgId, userId, false, provider))
      .filter(({ id, isOwner, status }) => isOwner && status === "active" && !usable.some(account => account.id === id));
  }

  async function requireGoalApproval(auth: MemberAuth, usable: ConnectionAccount[], provider: string, { account, scope }: { account?: string; scope?: "personal" | "team" }) {
    if (scope === "team") return;
    const waiting = await unapprovedAccounts(auth, usable, provider);
    if (waiting.some(({ label }) => !account || sameAccountName(label, account))) throw new Error(ACCOUNT_NEEDS_APPROVAL);
  }

  async function requireExternalService(auth: MemberAuth, provider: string) {
    const visible = await accounts(auth, provider, "team");
    if (!visible.some((account) => account.status === "active")) {
      throw new Error(`No ${provider} account is enabled for external channels.`);
    }
    return visible;
  }

  async function currentMember(auth: MemberAuth) {
    const scope = await requireMember(auth);
    if (!scope.userId || !scope.memberId) return null;
    return db.query.member.findFirst({
      where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
      columns: { userId: true, role: true },
    }).then((row) => row ?? null);
  }

  async function isTeamAdmin(auth: MemberAuth): Promise<boolean> {
    return isOrgAdminRole((await currentMember(auth))?.role);
  }

  async function connectDefaults(auth: MemberAuth, audience: ConnectorAudience, provider: string, scope?: "personal" | "team", existing: ConnectionAccount[] = []) {
    if (scope) return { scope };
    // A bank is never the team's by default, whoever asks.
    if (provider === PLAID_SERVICE && !existing.length) {
      if (audience === "team") throw new Error("Only team accounts can be connected here, and everyone in the team could then read this bank account. Ask whether the person wants that. To keep it to themselves, they can connect it in their private chat with Setall or on Integrations.");
      return { scope: "personal" as const, chooseScope: audience === "direct" || audience === "mixed" };
    }
    if (audience === "mixed") {
      if (existing.some(account => account.scope === "team")) return { scope: "team" as const };
      if (existing.some(account => account.isOwner)) return { scope: "personal" as const };
    }
    return { scope: audience === "team" || (audience === "mixed" && await isTeamAdmin(auth)) ? "team" as const : "personal" as const,
      chooseScope: audience === "direct" || audience === "mixed" };
  }

  /** The owner. For a team account, a team admin or the member who connected it. */
  async function managesAccount(auth: MemberAuth, account: ConnectionAccount) {
    if (account.scope === "personal") return account.isOwner;
    const member = await currentMember(auth);
    return Boolean(member && managesTeamAccount(member, account));
  }

  async function resolveDisconnectTarget(auth: MemberAuth, input: z.infer<typeof disconnectInput>) {
    if (auth.current?.attributes.scheduledOccurrenceId) {
      return { ok: false as const, reason: "Disconnecting accounts is not allowed in scheduled tasks." };
    }
    const audience = await connectorAudience(auth, input.scope);
    if (audience === "external-team") {
      return { ok: false as const, reason: "Disconnecting accounts is unavailable in external channels." };
    }
    if (audience !== "direct" && input.scope === "personal") throw new Error(await manageElsewhere(auth));
    const scope = await requireMember(auth);
    if (!scope.userId || !scope.memberId) {
      return { ok: false as const, reason: "A linked member's chat is required to disconnect an account." };
    }
    const member = await db.query.member.findFirst({
      where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
      columns: { role: true },
    }).then((row) => row ?? null);
    if (!member) {
      return { ok: false as const, reason: "Only current team members can disconnect an account." };
    }
    const usable = (await accounts(auth, input.service, input.scope)).filter(item => !input.scope || item.scope === input.scope);
    const visible = usable.filter(item => audience === "direct" || item.scope === "team");
    if (!visible.length) {
      if (usable.some(item => item.isOwner)) return { ok: false as const, reason: await manageElsewhere(auth) };
      return { ok: false as const, reason: `No connected ${input.service} account was found.` };
    }
    if (!input.account || !input.scope) {
      return {
        ok: false as const,
        reason: `Pass both account and scope explicitly before asking to disconnect. Available accounts: ${JSON.stringify(accountViews(visible))}`,
      };
    }
    const matches = matchAccountsByName(visible, input.account, (item) => item.label);
    if (matches.length !== 1) {
      return {
        ok: false as const,
        reason: `Select the exact account by name and scope before disconnecting. Available accounts: ${JSON.stringify(accountViews(visible))}`,
      };
    }
    const [target] = matches;
    if (target.scope === "team" && !managesTeamAccount({ userId: scope.userId, role: member.role }, target)) {
      return { ok: false as const, reason: teamManagersOnly(target, "disconnect") };
    }
    if (isBorrowed(target)) {
      return { ok: false as const, reason: `${ownerOnly(target, "disconnect")} This person can remove it from their own list with integration_manage (share_account with sharing leave_shared).` };
    }
    return {
      ok: true as const,
      actor: { organizationId: scope.orgId, userId: scope.userId, role: member.role },
      target,
    };
  }

  async function serviceName(id: string, signal: AbortSignal) {
    try {
      return (await team.getService(id, { signal })).displayName || id;
    } catch (error) {
      logOomolFailure(error, orgId, signal);
      return id;
    }
  }

  async function inspectConnectable(orgId: string, id: string, signal: AbortSignal): Promise<{
    displayName: string;
    mode: ChatConnectMode;
  }> {
    if (isHiddenCatalogService(id)) return { displayName: id, mode: "unsupported" };
    let detail;
    try {
      detail = await team.getService(id, { signal });
    } catch (error) {
      logOomolFailure(error, orgId, signal);
      if (error instanceof OomolConnectorError && error.status === 404) {
        return { displayName: id, mode: "unsupported" };
      }
      // Transient catalog lookup failure: fall back to the connect page's own check.
      return { displayName: id, mode: "oauth" };
    }
    const displayName = detail.displayName || id;
    let hasOAuthApp = deploymentOAuthApp(detail, env) !== null;
    if (!hasOAuthApp && detail.authTypes.includes("oauth2") && !connectModes(detail).includes("oauth") && project) {
      try {
        const configs = await project.listProviderConfigs({ signal });
        hasOAuthApp = Boolean(findOrganizationOAuthConfig(configs, orgId, id));
      } catch (error) {
        logOomolFailure(error, orgId, signal);
        // Without provider configs, fall through to catalog-only eligibility.
      }
    }
    return { displayName, mode: resolveChatConnectMode(detail, hasOAuthApp) };
  }

  /** The service's page on Integrations. It asks for a web login, so unlike a sign-in link it can be shown to a room and never expires. */
  function servicePage(id: string, auth: MemberAuth) {
    return chatLink(`/connector/${encodeURIComponent(id)}`, memberScope(auth)?.orgId ?? "", auth.current?.authenticator, env);
  }

  /** Why this chat cannot show a sign-in link for a service, and what helps instead. Null when it can. */
  function chatConnectBlocked(ctx: ToolContext, id: string, expired = false): string | null {
    const { auth } = ctx.session;
    const current = auth.current;
    const name = formatProviderName(id);
    const page = servicePage(id, auth);
    // Nobody is there to open a sign-in link in a scheduled run.
    if (current?.attributes.scheduledOccurrenceId) {
      return (expired ? `The ${name} account's sign-in has expired, and nobody can sign in again during a scheduled run.`
        : `No account is available for this scheduled task: ${name} is not connected, and nobody can sign in during a scheduled run.`) +
        ` In the result, say so, give this link to ${expired ? "reconnect" : "connect"} it: ${page} and say that afterwards the person can ask you to run the task again.`;
    }
    if (current?.attributes.webAudience) {
      return `Accounts are not connected in this shared chat. Tell the person to ${expired ? "reconnect" : "connect"} ${name} at ${page} and then ask again here.`;
    }
    if (!current || current.principalType !== "user" || !CHAT_CONNECT_CHANNELS.has(current.authenticator)) {
      return `Connecting an account is not available in this chat. Tell the person to ${expired ? "reconnect" : "connect"} ${name} at ${page}.`;
    }
    return null;
  }

  /** Whom this person can ask about a team account they do not manage: whoever connected it, or the admins once that person left. */
  async function reconnectElsewhere(auth: MemberAuth, account: ConnectionAccount, step = "reconnect it") {
    const { orgId } = await requireMember(auth);
    const connector = account.connectedByUserId ? await db.query.member.findFirst({
      where: { organizationId: orgId, userId: account.connectedByUserId }, columns: {}, with: { user: { columns: { name: true } } },
    }) : undefined;
    const who = (connector && namesOf([connector.user])) || await adminNames(orgId) || "a team admin";
    return `${teamManagersOnly(account, "reconnect")} Tell the person to ask ${who} to ${step} at ${servicePage(account.provider, auth)} and then try again.`;
  }

  /** What to do about an account whose sign-in stopped working in the middle of a call. */
  async function expiredAdvice(ctx: ToolContext, account: ConnectionAccount, hideLabel: boolean) {
    const { auth } = ctx.session;
    if (!teamAudience((await connectorRoom(auth)).audience)) return EXTERNAL_RECONNECT;
    if (isBorrowed(account)) return ownerOnly(account, "reconnect", hideLabel);
    if (!await managesAccount(auth, account)) return reconnectElsewhere(auth, account);
    return chatConnectBlocked(ctx, account.provider, true) ?? "Retry once to send the user a link to reconnect it.";
  }

  async function accessAdvice(ctx: ToolContext, account: ConnectionAccount, hideLabel: boolean, reason: "scope_missing" | "refused") {
    const { auth } = ctx.session;
    const check = "Check the target and access first. A wrong or missing target can give the same response. " +
      "Only suggest a permission if it fits the requested change. The status alone does not establish the cause. ";
    if (!teamAudience((await connectorRoom(auth)).audience)) {
      return reason === "scope_missing" ? `${EXTERNAL_RECONNECT} It needs that permission.`
        : check + "If needed, ask a team admin to check access.";
    }
    const { orgId } = await requireMember(auth);
    const service = formatProviderName(account.provider), page = servicePage(account.provider, auth);
    const lookup = { signal: ctx.abortSignal, timeoutMs: reason === "refused" ? 1_500 : undefined };
    const configs = await project?.listProviderConfigs(lookup).catch(() => []) ?? [];
    const teamApp = findOrganizationOAuthConfig(configs, orgId, account.provider)?.id;
    const config = configs.find(row => row.id === account.providerConfigId && row.service === account.provider);
    const usesKey = config && config.authType !== "oauth2";
    if (reason === "refused") {
      const alternatives = "If access is the issue, offer another authorized account or provide the content so the person can commit or finish the change by hand. " +
        (isBorrowed(account) ? ownerOnly(account, "reconnect", hideLabel) + " " : "");
      if (usesKey) return check + alternatives + "Permissions are unknown for this key. Its owner can check them with the service.";
      const detail = config?.oauthSource === "system" ? await team.getService(account.provider, lookup) : undefined;
      const facts = defaultPermissionFacts(detail?.oauthClientConfig);
      const setup = teamApp === account.providerConfigId
        ? `A team admin can check the team's own OAuth app at ${page}. Changing its permissions signs out all its accounts. Their managers must then reconnect them.`
        : `A team admin can ${teamApp ? "check" : "register"} the team's own OAuth app with the permission at ${page}. Then add the account as a new account.`;
      return check + facts + " Signing in again cannot add a permission the app does not request. " + alternatives + setup;
    }
    // A reconnect keeps the app the account signed in with. Only a new account moves to the team's own.
    const otherApp = !usesKey && teamApp && teamApp !== account.providerConfigId;
    const step = usesKey ? `create a key with that permission at ${service} and reconnect it with that key`
      : otherApp ? "add the account again as a new one" : "reconnect it and approve that permission";
    const how = isBorrowed(account) ? `${ownerOnly(account, "reconnect", hideLabel)} Tell the person to ask them to ${step}.`
      : !await managesAccount(auth, account) ? await reconnectElsewhere(auth, account, step)
      : chatConnectBlocked(ctx, account.provider) ? `Tell the person to ${step} at ${page} and then try again.`
      : `Call integration_connect now with action ${hideLabel || otherApp ? "connect" : "reconnect"}, source oomol, service "${account.provider}", scope "${account.scope}"${hideLabel || otherApp ? "" : `, account "${account.label}"`} and ${otherApp ? "another" : "missingPermission"} true. It sends the person a link. ` +
        `Tell them to ${usesKey ? `enter a key there that has this permission, created at ${service}` : "approve every permission there"}. Then run the action again${otherApp ? " with the new account" : ""}.`;
    if (usesKey) return how;
    if (otherApp) return `${how} Do not suggest a reconnect: it keeps the app the account signed in with, and only a new account uses the team's own OAuth app. The old one can be disconnected afterwards.`;
    return `${how} If it still fails with scope_missing after a new sign-in, do not ask for another one: ` + (teamApp
      ? `the team's own OAuth app does not request that permission. ${await isTeamAdmin(auth) ? "This person, a team admin," : await adminNames(orgId) || "A team admin"} must enable it at ${page}, which signs out every account on that app, and then the account must be reconnected.`
      : `the app used for it does not request that permission. A team admin can register the team's own OAuth app with it at ${page}, or whoever runs this deployment can add it. Then the account must be added again as a new one, because a reconnect can keep the old app.`);
  }

  /**
   * Show the requester a private sign-in link and wait for it. Returns the connected row's ID once /connect/callback
   * resumes the turn; eve fails the call instead for scheduled turns and for a sign-in that is cancelled or declined.
   */
  async function connectFromChat(
    ctx: ToolContext,
    target: { service: string; scope: "personal" | "team"; connectionId?: string; chooseScope?: boolean; missingAccess?: boolean },
    chatLocale?: Locale,
  ) {
    const audience = await connectorAudience(ctx.session.auth, target.scope);
    if (audience === "external-team") {
      throw new Error("Connecting accounts is unavailable in external channels.");
    }
    if (target.scope === "team" && target.connectionId) {
      const existing = (await accounts(ctx.session.auth, target.service, "team")).find((account) => account.id === target.connectionId);
      if (existing && !await managesAccount(ctx.session.auth, existing)) throw new Error(await reconnectElsewhere(ctx.session.auth, existing));
    }
    const blocked = chatConnectBlocked(ctx, target.service, Boolean(target.connectionId));
    if (blocked) throw new Error(blocked);
    const { orgId, userId, memberId } = await requireMember(ctx.session.auth);
    if (!userId || !memberId) throw new Error("No account is available in this scope. Ask the person to connect one from their own chat or Integrations.");
    requireConnectService(target.service);
    const { displayName, mode } = await inspectConnectable(orgId, target.service, ctx.abortSignal);
    if (mode === "setup_required") {
      const page = servicePage(target.service, ctx.session.auth);
      const admin = await isTeamAdmin(ctx.session.auth);
      throw new Error(`Nobody in this team can connect ${displayName} yet: a team admin must first add the team's own OAuth app for it. ` + (admin
        ? `This person is a team admin. Tell them to set it up at ${page} and then ask again here.`
        : `This person is not an admin. Tell them to ask ${await adminNames(orgId) || "a team admin"} to set it up at ${page} and then ask again here.`));
    }
    if (mode === "unsupported") {
      throw new Error(
        `${displayName} (${target.service}) is not supported for connection yet and is not available on the Integrations page. Do not send the user to the Integrations page to look for it; let them know it cannot be connected yet and suggest a supported alternative if one fits.`,
      );
    }
    const full: ConnectTarget = {
      orgId, userId, memberId, ...target,
      serviceName: displayName,
      locale: chatLocale ?? await memberLocale(userId),
      callId: ctx.callId,
      session: ctx.session,
      // A new account that can be the person's own: what Waka reads with it is answered in front of the room.
      ...((audience === "mixed" || audience === "personal") && !target.connectionId && (target.chooseScope || target.scope === "personal")
        && { roomSession: ctx.session.id }),
    };
    const { token } = await ctx.getToken(connectorSignIn(full), { authKey: connectAuthKey(full), displayName: full.serviceName });
    const connected = (await accounts(ctx.session.auth, target.service)).find((account) => account.id === token);
    if (!connected) throw new Error("The sign-in finished, but the account is not available. Ask the user to try connecting again.");
    return connected;
  }

  /** For the result of the call that added the account: what the web shows as a card on the service's page. Empty where no event handler could be set up. */
  async function watchNote(ctx: ToolContext, { provider, scope, status }: ConnectionAccount): Promise<{ note?: string }> {
    const [example] = appEventExamples(provider, "en");
    if (!example || status !== "active" || !appEventsAvailable(env)) return {};
    // A failed check only drops the offer. The person's request goes on.
    const chat = await verifiedInteractiveChat(ctx.session, ctx.session.turn?.id, () => chatAudience(ctx.session.auth)).catch(() => null);
    // A personal account can be watched from a direct chat only.
    if (!chat || (chat.sharedRoom && scope === "personal")) return {};
    // Setup links and results go to web chat, which a Teams-only member can never open.
    const user = await db.query.user.findFirst({ where: { id: chat.userId }, columns: { email: true } }).catch(() => undefined);
    if (!user || isTeamsPlaceholderEmail(user.email)) return {};
    return { note: `Setall can also watch this account for new events, for example: "${example}" Finish the person's request first. Then you may offer this once, in one sentence and in their language. Never set it up unless they ask, and do not offer it if it already came up in this conversation.` };
  }

  async function dispatchAction(input: z.infer<typeof execution>, ctx: ToolContext, account: ConnectionAccount,
    action: Record<string, unknown>, signedIn = false, consent?: RoomConsent, approvedByTask = false, approvedByPolicy = false): Promise<ActionResult | ActionFailedResult> {
    if (!project) throw new Error("Connector execution credentials are missing. The action could not run.");
    const reply = ctx.session.auth.current?.attributes.gmailReplyConnection;
    const threadId = ctx.session.auth.current?.attributes.gmailReplyThread;
    if (reply && (account.id !== reply || action.operationType !== "read" || isBorrowed(account) ||
        input.actionId !== "gmail.fetch_message_by_thread_id" || input.input?.threadId !== threadId)) {
      throw new Error("This check may only read the original Gmail thread.");
    }
    const department = departmentReader(account);
    if (department && !connectorReadsOnly(action, input.actionId)) throw new Error(departmentReadOnly(account));
    const shared = reply || sharedTeamsChat(ctx.session.auth) || ctx.session.auth.current?.attributes.webAudience || consent || isGoalWake(ctx.session.auth.current);
    if (shared || approvedByPolicy || department) {
      // Each batch item is an independent dispatch. Discard stale grants and audiences between items.
      const visible = await accounts(ctx.session.auth, account.provider, account.scope);
      if (!visible.some(row => row.status === "active" && connectorGrant(row) === connectorGrant(account))) {
        throw new TerminalAccountError(account.scope === "team" ? "The team connection is no longer available." : "The personal connection is no longer available.");
      }
    }
    if (!approvedByTask && (shared || approvedByPolicy)) {
      const asks = await needsActionApproval(ctx.session.auth, account, action, input, { consent, project, ctx: ctx.approval ? undefined : ctx });
      if (asks && asks !== "approved" && !ctx.approval) throw new Error("The connector action requires approval.");
    }
    const label = consent ? "personal" : account.label;
    const operationType = String(action.operationType);
    const { connectedAccountId, providerConfigId } = account;
    if (!connectedAccountId || !providerConfigId) throw new Error("Reconnect the account before running this action.");
    const scope = memberScope(ctx.session.auth);
    const actor = { orgId: scope?.orgId, userId: scope?.userId, source: "agent" as const };
    const started = Date.now();
    const finished = (outcome: "success" | "failed" | "unknown") => captureProductEvent("waka_connector_action_finished", actor, {
      provider_class: "catalog", operation_class: operationType === "read" ? "read" : operationType === "destructive" ? "destructive" : "write", scope: account.scope, outcome, duration_ms: Date.now() - started,
      task_approved: approvedByTask || undefined,
    });
    if (signedIn) captureProductEvent("waka_action_resumed", agentActor(ctx.session.auth.current, ctx.session.id + ":" + ctx.callId + ":sign-in"), {
      ...agentDimensions(ctx.session.auth.current), resume_reason: "sign_in",
    });
    try {
      const output = await project.execute({
        actionId: input.actionId,
        userId: account.subjectId,
        connectedAccountId,
        providerConfigId,
        input: input.input ?? {},
      }, { signal: ctx.abortSignal });
      if (reply) {
        const messages = record(output)?.messages;
        if (Array.isArray(messages) && messages.some(message => (!record(message)?.threadId || record(message)?.threadId === threadId) &&
            incomingGmailId(message, account.label))) {
          gmailReplyRead.update(() => String(ctx.session.auth.current!.attributes.scheduledOccurrenceId));
        }
      }
      finished("success");
      return { ok: true, service: account.provider, account: label, operationType, result: { output } };
    } catch (error) {
      const ambiguous = operationType !== "read" && (!(error instanceof OomolConnectorError) ||
        ["timeout", "network", "proxy_upstream_timeout", "response_too_large", "invalid_response"].includes(error.errorCode));
      finished(ambiguous ? "unknown" : "failed");
      logOomolFailure(error, memberScope(ctx.session.auth)?.orgId, ctx.abortSignal);
      try {
        if (error instanceof OomolConnectorError) {
          if (error.errorCode === "scope_missing") {
            return { ok: false, status: "action_failed", service: account.provider, account: label,
              error: "scope_missing", httpStatus: error.status, detail: error.detail,
              guidance: scopeGuidance(action, await accessAdvice(ctx, account, !!consent, "scope_missing")) };
          }
          if (["credential_expired", "connected_account_not_found"].includes(error.errorCode)) {
            // Only the call that moves the account to expired emails about it.
            if (await markConnectionExpired({ id: account.id, connectedAccountId }).catch(() => false)) {
              captureProductEvent("waka_connection_reauth_required", actor, {
                provider_class: "catalog", reason: error.errorCode === "credential_expired" ? "expired" : "revoked", scope: account.scope,
              });
              await notifyConnectorExpired(account.id);
            }
            if (isHiddenCatalogService(account.provider)) {
              throw new TerminalAccountError(HIDDEN_CHAT_APP_EXPIRED_MESSAGE);
            }
            throw new TerminalAccountError(`This account's sign-in expired. ${await expiredAdvice(ctx, account, !!consent)}`);
          }
          if (ambiguous) {
            throw new Error(WRITE_UNKNOWN);
          }
          const refused = operationType !== "read" && (error.status === 403 || error.status === 404);
          if (refused || (error.detail && error.errorCode !== "timeout" && error.errorCode !== "proxy_upstream_timeout")) {
            const guidance = refused && await accessAdvice(ctx, account, !!consent, "refused").catch(() => undefined);
            return { ok: false, status: "action_failed", service: account.provider, account: label,
              error: publicErrorCode(error.errorCode), httpStatus: error.status, detail: error.detail, ...(guidance && { guidance }) };
          }
        }
        connectorFailure(error);
      } catch (failure) {
        // Right after a sign-in in this call, eve would label a thrown error a failed sign-in in the chat's public status.
        if (signedIn && failure instanceof Error) {
          return { ok: false, status: "action_failed", service: account.provider, account: label, error: failure.message };
        }
        throw failure;
      }
    }
  }

  async function resolveActionAccount(auth: MemberAuth, input: z.infer<typeof execution>, provider: string, audience: ConnectorAudience, action: Record<string, unknown>) {
    if (input.scope === "personal" && channelEvent(auth)) {
      if (action.operationType !== "read") throw new Error("Only read actions are available on the event source account.");
      const account = await eventSourceAccount(auth, provider);
      if (input.account && !sameAccountName(account.label, input.account)) throw new Error("Only the event source account is available.");
      return account;
    }
    const external = audience === "external-team";
    const listed = external
      ? (await requireExternalService(auth, provider)).filter(account => account.status === "active")
      : (await accounts(auth, provider, input.scope)).filter(account => !input.scope || account.scope === input.scope);
    // A change never picks an account of the department, and says why when only such an account was meant.
    const visible = connectorReadsOnly(action, input.actionId) ? listed : listed.filter(account => !departmentReader(account));
    if (visible.length < listed.length) {
      const named = (rows: ConnectionAccount[]) => !input.account ? rows : matchAccountsByName(rows, input.account, account => account.label);
      const [meant] = named(listed).filter(departmentReader);
      if (meant && !named(visible).length) throw new Error(departmentReadOnly(meant));
    }
    let matches = !input.account ? visible : matchAccountsByName(visible, input.account, account => account.label);
    if (!matches.length) await requireGoalApproval(auth, visible, provider, input);
    if (!visible.length) return null;
    if (audience === "mixed" && !input.scope && matches.some(a => a.scope === "team")) {
      matches = matches.filter(a => a.scope === "team");
    }
    if (matches.length !== 1) {
      const choice = external ? "an external-enabled account by name" : "a connected account by name and scope";
      throw new Error(`Select ${choice}. Available accounts: ${JSON.stringify(accountViews(matches.length ? matches : visible, audience, true))}`);
    }
    const [account] = matches;
    if (isBorrowed(account) && account.status !== "active") {
      if (account.status === "expired" && isHiddenCatalogService(provider)) {
        throw new Error(HIDDEN_CHAT_APP_EXPIRED_MESSAGE);
      }
      throw new Error(`This account's sign-in is not working. ${ownerOnly(account, "reconnect", audience !== "direct")}`);
    }
    return account;
  }

  /** Whether the task of this scheduled run was approved to make this very call without asking. */
  async function coveredByTask(auth: MemberAuth, action: Record<string, unknown>, input: z.infer<typeof execution>, account: ConnectionAccount | null, audience: ConnectorAudience) {
    // A person who wants to see this one first gets their way, also in a run.
    if (input.askFirst || audience === "external-team" || audience === "event-source") return false;
    return approvedForTask(auth, { action, actionId: canonicalId(action, input.actionId), rawId: input.actionId, input: input.input ?? {}, account });
  }

  /** Asks the creator of a scheduled task about this one call, in their private chat. Null when this run may not ask. */
  async function askCreator(session: { id: string; parent?: unknown; auth: MemberAuth }, { callId, action, input, account, audience, required }: {
    callId: string; action: Record<string, unknown>; input: z.infer<typeof execution>; account: ConnectionAccount | null; audience: ConnectorAudience; required: "rule" | "requested" | { reason: ReviewReason };
  }) {
    if (account?.status !== "active" || !account.connectedAccountId || (audience !== "direct" && audience !== "team")) return null;
    // It never runs without a known type, so an approval would only be followed by an error.
    if (!OPERATION_TYPES.has(action.operationType)) return null;
    const id = canonicalId(action, input.actionId), values = input.input ?? {};
    const ask = await askable(session, { callId, action, actionId: id, rawId: input.actionId, input: values, account }, required !== "requested");
    if (!ask) return null;
    // The run can correct this and call again, so it costs no card.
    const problem = connectorInputProblem(action, values);
    if (problem) return { type: "denied" as const, reason: problem };
    const language = input.language ?? ask.locale, channel = session.auth.current!.authenticator;
    const { prompt, ...card } = askCard({ ...input, input: values, account: account.label, scope: account.scope, sharedBy: account.sharedBy, language }, channel, action, id, account, ask);
    const claim = await ask.claim();
    if (claim !== "held") return claim ? { type: "denied" as const, reason: WAIT_FOR_ANSWER } : null;
    const target: ActionPin = { grant: connectorGrant(account), connectionId: account.id, actionId: id, rawId: input.actionId, canAlwaysApprove: false, asked: ask.pin(language, card) };
    try {
      await rememberConnectorTarget("connector-action-target", memberScope(session.auth)!.orgId, session.auth.current!.principalId, JSON.stringify([session.id, callId]), JSON.stringify(target), session);
    } catch (error) {
      await ask.release();
      throw error;
    }
    approvalPrompts.set(callId, prompt);
    return "user-approval" as const;
  }

  /**
   * Check the actions proposed for a scheduled task. Returns the ones its card has to name. One that runs without asking
   * anyway is left out, and one that cannot be approved ahead of time refuses the whole call with the reason.
   */
  async function reviewTaskActions(auth: MemberAuth, proposals: z.infer<typeof taskAction>[], visibility: "org" | "personal", signal: AbortSignal): Promise<ReviewedTaskAction[]> {
    const { userId } = await requireMember(auth);
    if (!userId) throw new Error("Only a team member can approve actions for a task.");
    const reviewed = new Map<string, ReviewedTaskAction>();
    for (const proposal of proposals) {
      const { actionId } = proposal;
      if (visibility === "org" && proposal.scope === "personal") throw new Error(`A team task uses team accounts only, so ${actionId} cannot use a personal account.`);
      const scope = visibility === "org" ? "team" : proposal.scope;
      const audience = await connectorAudience(auth, scope);
      if (audience === "external-team" || audience === "event-source") throw new Error("Actions for a task can only be approved in an internal chat.");
      const { action, provider } = await getAction(actionId, signal);
      const fields: ConsentFields = { fixed: connectorInput(action, proposal.fixed), variable: proposal.variable };
      // An input that a run fills in counts as given, so a call that could ask is never taken for one that runs without asking.
      const probe = { actionId, account: proposal.account, scope, input: { ...fields.fixed, ...Object.fromEntries(fields.variable.map(name => [name, "all"])) } };
      const account = await resolveActionAccount(auth, probe, provider, audience, action);
      if (account && departmentReader(account)) throw new Error(`The ${provider} account "${account.label}" is shared with this person's department for private chats only, so a task cannot use it.`);
      if (account?.status !== "active" || !account.connectedAccountId) throw new Error(`No working ${provider} account is available for ${actionId}. Ask the person to connect one first, then create or change the task.`);
      const id = canonicalId(action, actionId);
      // Review the scheduled action under its run policy, without an interactive decision.
      if (!await needsActionApproval(auth, account, action, probe, { unattended: true })) continue;
      const rule = consentRule(id);
      if (!rule) throw new Error(notAheadOfTime(actionId));
      const problem = connectorInputProblem(action, probe.input) ?? consentProblem(rule, fields);
      if (problem) throw new Error(`${actionId}: ${problem}`);
      const policy = await readConnectionToolPolicy(account.id, [id, actionId]);
      if (policy === "ask" && !await managesAccount(auth, account)) {
        throw new Error(`${actionId} is set to always ask on this account, so only someone who manages the account can approve it for a task. Remove it from actions and tell the person.`);
      }
      const consent = { ...fields, connectionId: account.id, connectedAccountId: account.connectedAccountId, actionId: id, approvedByUserId: userId };
      reviewed.set(stableJson(consent), { consent, action, account, policy });
    }
    return [...reviewed.values()];
  }

  /** The approvals a task keeps through this edit, as its card shows them again. One that no longer counts is dropped. */
  async function keptTaskActions(auth: MemberAuth, consents: TaskConsent[], visibility: "org" | "personal", signal: AbortSignal): Promise<ReviewedTaskAction[]> {
    const { orgId } = await requireMember(auth);
    const kept: ReviewedTaskAction[] = [];
    for (const consent of consents) {
      const row = await db.query.connection.findFirst({ where: { id: consent.connectionId, organizationId: orgId }, columns: { provider: true } });
      const [account] = row ? await listConnectionAccounts(orgId, row.provider, consent.approvedByUserId, consent.connectionId) : [];
      // Whoever edits the task, the approval stays that of the person who gave it.
      if (!account || !await approverMayUse(consent, { organizationId: orgId, visibility }, account, [consent.actionId])) continue;
      const policy = await readConnectionToolPolicy(account.id, consent.actionId);
      if (policy === "off") continue;
      const { action } = await getAction(consent.actionId, signal);
      const rule = consentRule(consent.actionId);
      if (rule && !consentProblem(rule, consent)) kept.push({ consent, action, account, policy });
    }
    return kept;
  }

  async function permissionAccount(auth: MemberAuth, input: z.infer<typeof permissionQuery>) {
    const actor = await verifiedPolicyMember(auth);
    if (!actor) throw new Error("Tool permissions require a verified internal chat.");
    if (actor.room.audience !== "direct" && input.scope === "personal") throw new Error(await manageElsewhere(auth));
    const scoped = (await accounts(auth, input.service, input.scope))
      .filter(a => !input.scope || a.scope === input.scope);
    const usable = !input.account ? scoped : matchAccountsByName(scoped, input.account, a => a.label);
    const visible = usable.filter(a => actor.room.audience === "direct" || a.scope === "team");
    if (!visible.length && usable.some(a => a.isOwner)) throw new Error(await manageElsewhere(auth));
    if (visible.length !== 1) throw new Error("Select one connected account by exact name and scope.");
    const account = visible[0]!;
    return { account, actor, canManage: await managesAccount(auth, account) };
  }

  async function permissionPlan(auth: MemberAuth, input: z.infer<typeof permissionChange>, signal: AbortSignal) {
    const { actor, account, canManage } = await permissionAccount(auth, input);
    if (!canManage) throw new Error(isBorrowed(account) ? ownerOnly(account, "change tool permissions on") : teamManagersOnly(account, "change tool permissions on"));
    if (Boolean(input.resetAll) === Boolean(input.changes)) throw new Error("Provide changes or resetAll, exclusively.");
    const catalog = input.changes?.some(change => change.mode !== "default")
      ? await connectorToolCatalog(input.service, signal, env).catch(() => { throw new Error("Cannot verify the connector catalog."); })
      : new Map();
    const previous = await listConnectionToolPolicies(account.id);
    const updates = input.changes?.map(({ actionId, mode }) => ({ actionId, mode: mode === "default" ? null : mode }))
      ?? Array.from(previous.keys(), actionId => ({ actionId, mode: null }));
    if (!updates.length || new Set(updates.map(u => u.actionId)).size !== updates.length) throw new Error("Select distinct tools with changes to make.");
    const changes = updates.map(({ actionId, mode }) => {
      const from = previous.get(actionId) ?? null;
      if (mode === from) throw new Error(`No change for ${actionId}.`);
      if (mode && !catalog.has(actionId)) throw new Error(`Unknown tool for this service: ${actionId}.`);
      return { actionId, from, to: mode };
    });
    const pin = JSON.stringify([connectorGrant(account), !!input.resetAll, changes]);
    return { actor, account, changes, updates, pin, previous };
  }

  async function accountActor({ auth, schedule }: ToolContext["session"]) {
    const attrs = auth.current?.attributes;
    if (schedule || attrs?.eventRunId || attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || isExternalSlackSender(auth)) {
      throw new Error("Managing accounts requires an interactive internal chat.");
    }
    const audience = await connectorAudience(auth);
    const member = await currentMember(auth);
    const scope = memberScope(auth);
    if (!member || !scope?.memberId || audience === "external-team") throw new Error("A verified internal member is required.");
    return { ...member, organizationId: scope.orgId, memberId: scope.memberId, audience, source: "agent" as const,
      personalOnly: audience === "direct" ? "" : await manageElsewhere(auth) };
  }

  type AccountActor = Awaited<ReturnType<typeof accountActor>>;

  async function renamePlan(actor: AccountActor, input: { service: string; renames: NonNullable<ManageAccountInput["renames"]> }, tx?: Database) {
    const service = parseServiceId(input.service);
    if (!service) throw new Error("Invalid connector service. Select a service from the catalog.");
    const sources = input.renames.map(entry => entry.account);
    if (new Set(sources).size !== sources.length) throw new Error("List each current account only once.");
    const database = tx ?? db;
    const allRows = await database.query.connection.findMany({
      where: { ...managedConnectionWhere(actor.organizationId, actor.userId), provider: service },
      with: { owner: { columns: { userId: true } } },
      orderBy: { id: "asc" },
    });
    const matched = input.renames.map((entry) => {
      if (actor.audience !== "direct" && entry.scope === "personal") throw new Error(actor.personalOnly);
      if (actor.audience === "personal" && entry.scope === "team") throw new Error("Team accounts are disabled in Slack channels.");
      const scoped = allRows.filter(r => r.ownerMemberId === (entry.scope === "team" ? null : actor.memberId));
      const found = matchAccountsByName(scoped, entry.account, r => r.accountLabel ?? "");
      if (found.length !== 1 || !found[0]?.accountLabel) throw new Error(`No accessible ${entry.scope} ${service} account named "${entry.account}" was found.`);
      return { entry, row: found[0]! };
    });
    if (new Set(matched.map(({ row }) => row.id)).size !== matched.length) {
      throw new Error("List each current account only once.");
    }
    // Lock in a stable order, then check the live owner, role and grant before writing anything.
    if (tx) {
      const toLock = [...matched.map(({ row }) => row)].sort((a, b) => a.id.localeCompare(b.id));
      for (const row of toLock) {
        const locked = await lockManagedAccount(tx, actor, row.id);
        if (!locked || locked.provider !== service || locked.ownerMemberId !== row.ownerMemberId) {
          throw new Error("Account access changed. Request fresh approval.");
        }
        Object.assign(row, locked);
      }
    }
    const targets = [];
    for (const { entry: { scope, newName }, row } of matched) {
      const from = row.accountLabel!;
      if (!canManageAccount(actor, row)) throw new Error(teamManagersOnly({ provider: service, label: from }, "rename"));
      const to = normalizeAccountLabel(newName);
      if (!to) throw new Error(`Use 1–${ACCOUNT_LABEL_MAX} characters without control characters for the new name of "${from}".`);
      if (from === to) throw new Error(`"${from}" is unchanged. Omit it or choose a different name.`);
      const grant = connectorGrant({ ...row, subjectId: row.remoteUserId, label: from, scope });
      targets.push({ id: row.id, from, to, scope, grant, status: row.status });
    }
    const names = targets.map(target => target.to);
    if (new Set(names).size !== names.length) throw new Error("Choose a distinct new name for each account.");
    const taken = await database.query.connection.findFirst({
      where: { organizationId: actor.organizationId, provider: service, accountLabel: { in: names }, id: { notIn: targets.map(t => t.id) } },
      columns: { accountLabel: true },
    });
    if (taken) throw new Error(`The name "${taken.accountLabel}" is already taken for ${service}.`);
    return { targets, pin: JSON.stringify([service, actor.memberId, targets]) };
  }

  /** The account named in a share or leave request. Both concern one person's own list, so they need a direct chat. */
  async function sharingTarget(actor: AccountActor, { service, account }: ManageAccountInput, change: string) {
    if (actor.audience !== "direct") throw new Error(actor.personalOnly);
    if (!account) throw new Error("Pass the exact account name.");
    const matches = matchAccountsByName(await chatConnectionAccounts(actor.organizationId, actor.userId, false, service), account, a => a.label);
    if (matches.length > 1) throw new Error(`Several ${service} accounts match "${account}". Pass the exact account name.`);
    const target = matches[0];
    if (!target) throw new Error(`No accessible ${service} account named "${account}" was found.`);
    if (target.scope === "team") throw new Error(`"${account}" is a team account that every member can use. Only a personal account can be ${change}.`);
    return target;
  }

  async function sharePlan(actor: AccountActor, input: ManageAccountInput) {
    const target = await sharingTarget(actor, input, "shared with specific teammates");
    if (isBorrowed(target)) throw new Error(ownerOnly(target, "share"));
    // Naming teammates would end the department's access, which this card does not show.
    if (target.accessScope === "department") throw new Error(`"${target.label}" is shared with this person's department. To share it with specific teammates instead, they change who can use it on its page in Integrations: ${consoleUrl("/connector", actor.organizationId)}`);
    const remove = input.action === "remove_teammate";
    if (remove && input.teammates?.length !== 1) throw new Error("Specify one teammate to remove.");
    if (!input.teammates) throw new Error("Name the teammates to share with.");
    const [members, access] = await Promise.all([
      db.query.member.findMany({ where: { organizationId: actor.organizationId }, columns: { id: true }, with: { user: { columns: { name: true, email: true } } } }),
      db.query.connectionMemberAccess.findMany({ where: { connectionId: target.id }, columns: { memberId: true }, orderBy: { memberId: "asc" } }),
    ]);
    // Slack-only and Teams-only members have no console account to use it from.
    const teammates = members.filter(m => m.id !== actor.memberId && !isTeamPlaceholderEmail(m.user.email));
    const current = access.map(row => row.memberId);
    const added = new Map<string, { name: string; email: string }>();
    for (const wanted of input.teammates) {
      const key = wanted.toLowerCase();
      const byEmail = teammates.filter(m => m.user.email.toLowerCase() === key);
      const matches = byEmail.length ? byEmail : teammates.filter(m => m.user.name.trim().toLowerCase() === key);
      if (!matches.length) throw new Error(`No other team member with a Setall account matches "${wanted}". Check list_team_members.`);
      if (matches.length > 1) throw new Error(`Several teammates are named "${wanted}". Use an email address.`);
      if (current.includes(matches[0]!.id) === remove) added.set(matches[0]!.id, matches[0]!.user);
    }
    if (remove && !added.size) throw new Error("This person already has no access.");
    if (!added.size) throw new Error(`"${target.label}" is already shared with everyone named. Nothing changed.`);
    if (!remove && current.length + added.size > CONNECTION_SHARE_LIMIT) throw new Error(`An account can be shared with at most ${CONNECTION_SHARE_LIMIT} teammates.`);
    const recipients = [...added.values()];
    const existing = teammates.filter(m => current.includes(m.id)).map(m => m.user);
    return { target, recipients, existing, current, memberIds: remove ? current.filter(id => !added.has(id)) : [...current, ...added.keys()],
      pin: JSON.stringify([input.action, connectorGrant(target), current, [...added]]) };
  }

  async function leavePlan(actor: AccountActor, input: ManageAccountInput) {
    const target = await sharingTarget(actor, input, "left");
    if (!isBorrowed(target)) throw new Error(`"${target.label}" belongs to this person. Use integration_connect with action disconnect to disconnect it.`);
    return { target, pin: JSON.stringify(["leave_shared", connectorGrant(target)]) };
  }

  async function scopePlan(actor: AccountActor, input: ManageAccountInput) {
    if (actor.audience !== "direct") throw new Error(actor.personalOnly);
    if (input.teammates) throw new Error("For named teammates, use share instead of changing ownership.");
    const scope = input.action === "share_team" ? "team" : "personal";
    const matches = input.account ? matchAccountsByName(await chatConnectionAccounts(actor.organizationId, actor.userId, false, input.service), input.account, a => a.label) : [];
    const target = matches.length === 1 ? matches[0] : undefined;
    if (!target) throw new Error("No accessible account with this name.");
    if (target.scope === scope && target.accessScope !== "department") throw new Error("This account already has that scope.");
    if (target.status === "reconnecting") throw new Error("Finish reconnecting this account first.");
    if (target.scope === "personal" ? !target.isOwner : !managesTeamAccount(actor, target)) throw new Error("Only the account manager can change access.");
    const grants = await db.query.connectionMemberAccess.findMany({ where: { connectionId: target.id }, columns: { memberId: true }, orderBy: { memberId: "asc" } });
    const pin = JSON.stringify([scope, connectorGrant(target), target.connectedByUserId, target.allowExternalChannels, target.department, grants]);
    return { target, scope, grants, pin };
  }

  async function commentPlan(actor: AccountActor, input: ManageAccountInput) {
    if (input.enabled === undefined) throw new Error("Say whether to turn answers in file comments on or off.");
    if (input.service !== GOOGLE_COMMENTS_SERVICE) throw new Error(`Only a ${GOOGLE_COMMENTS_SERVICE} account can answer in file comments.`);
    if (!await isGoogleCommentsEnabled(actor.organizationId)) throw new Error("Answers in file comments are not available for this team yet.");
    const target = await sharingTarget(actor, input, "used to answer in file comments");
    if (isBorrowed(target)) throw new Error(ownerOnly(target, "change this setting for"));
    if ((await googleCommentAccounts([target.id])).has(target.id) === input.enabled) {
      throw new Error(`Answers in file comments are already ${input.enabled ? "on" : "off"} for "${target.label}". Nothing changed.`);
    }
    return { target, enabled: input.enabled, pin: JSON.stringify(["comment_requests", connectorGrant(target), input.enabled]) };
  }

  async function externalPlan(actor: AccountActor, { service, account, action }: ManageAccountInput) {
    const open = action === "open_external_access";
    if (!isOrgAdminRole(actor.role)) throw new Error("Only a team admin can change external access. Ask an admin.");
    if (actor.audience === "personal") throw new Error("Team accounts are disabled in Slack channels.");
    if (!account) throw new Error("Pass the exact account name.");
    const teamRows = await db.query.connection.findMany({
      where: { organizationId: actor.organizationId, provider: parseServiceId(service) ?? "", ownerMemberId: { isNull: true } },
    });
    const matches = matchAccountsByName(teamRows, account, r => r.accountLabel ?? "");
    const row = matches.length === 1 ? matches[0] : undefined;
    if (!row || !row.accountLabel) throw new Error(`No ${service} team account named "${account}" was found. Personal accounts are never used in external channels.`);
    if (open === row.allowExternalChannels) throw new Error(`This account is already ${open ? "open" : "closed"} to external channels.`);
    if (open && !await externalChannelsOffered(actor.organizationId)) throw new Error("External channels are unavailable.");
    return { target: { id: row.id, label: row.accountLabel },
      pin: JSON.stringify([action, connectorGrant({ ...row, subjectId: row.remoteUserId, label: row.accountLabel, scope: "team" })]) };
  }

  async function resolveBatch(input: ConnectorBatch, ctx: Pick<ToolContext, "session" | "abortSignal">) {
    if (!project) throw new Error("Connector execution credentials are missing.");
    const { orgId, userId: memberUserId } = await requireMember(ctx.session.auth);
    // Batch pins also include the isolated session and call, and are consumed with the same principal ID.
    const userId = isExternalSlackSender(ctx.session.auth) ? orgId : memberUserId;
    if (!userId) throw new Error("A linked member's chat is required.");
    const audience = await connectorAudience(ctx.session.auth, input.scope);
    const visible = (await accounts(ctx.session.auth, input.service, input.scope)).filter(a => a.scope === input.scope);
    const unnamed = !input.account && audience !== "external-team" && audience !== "event-source";
    const matches = unnamed ? visible : input.account ? matchAccountsByName(visible, input.account, a => a.label) : [];
    if (!matches.length) await requireGoalApproval(ctx.session.auth, visible, input.service, input);
    if (unnamed && matches.length > 1) throw new Error(`Choose an account: ${JSON.stringify(accountViews(matches, audience, true))}`);
    const account = matches[0];
    if (account && departmentReader(account)) throw new Error(departmentReadOnly(account));
    if (matches.length !== 1 || account.status !== "active") {
      if (matches.length === 1 && account.status === "expired" && isHiddenCatalogService(input.service)) {
        throw new Error(HIDDEN_CHAT_APP_EXPIRED_MESSAGE);
      }
      throw new Error("Select an active account by exact name and scope. Connect or reconnect it before requesting the batch.");
    }
    const consent = roomConsent(ctx.session, audience, account);
    const files = repositoryBatch(input);
    const actions = new Map<string, Record<string, unknown>>();
    for (const [index, item] of input.items.entries()) {
      let action = actions.get(item.actionId);
      if (!action) {
        const found = await getAction(item.actionId, ctx.abortSignal);
        if (found.provider !== input.service) throw new Error("Every batch item must use the selected service.");
        action = found.action;
        actions.set(item.actionId, action);
      }
      const problem = connectorInputProblem(action, item.input);
      if (problem) throw new Error(`Item ${index + 1}: ${problem}`);
      const eligible = files
        ? canonicalId(action, item.actionId) === item.actionId && (action.operationType === "write" || action.operationType === "destructive")
        : outgoingConnectorAction(action, item.actionId, item.input);
      if (!eligible) throw new Error("Only outgoing actions or file changes in one repository can be batched.");
    }
    const overrides = await listConnectionToolPolicies(account.id);
    for (const [rawId, action] of actions) {
      const id = canonicalId(action, rawId);
      requireEnabled(overrides.get(id) ?? overrides.get(rawId), account, id, !!consent);
    }
    return { account, orgId, userId, actions, consent, audience };
  }

  const tools = {
    connector_search_actions: defineTool({
      description: "Find connector actions by keyword and see the personal and team accounts available to you. An account with sharedBy belongs to that teammate, who lets this person use it: its scope is personal, and only its owner can reconnect or change it. Shared Teams chats can use team accounts only. In chats that allow sign-in, running an action without an account opens sign-in.",
      inputSchema: z.object({ q: z.string().trim().min(1).max(200), service: service.optional(), limit: z.number().int().min(1).max(20).optional() }),
      toModelOutput: projectOutput,
      async execute(input, ctx) {
        const audience = await connectorAudience(ctx.session.auth);
        const visible = await accounts(ctx.session.auth, input.service);
        const activeExternalProviders = audience === "external-team"
          ? new Set(visible.filter(({ status }) => status === "active").map(({ provider }) => provider))
          : null;
        if (activeExternalProviders && input.service && !activeExternalProviders.has(input.service)) {
          return { actions: [] };
        }
        const visibleProviders = new Set(visible.map(({ provider }) => provider));
        if (input.service && isHiddenCatalogService(input.service) && !visibleProviders.has(input.service)) {
          return { actions: [] };
        }
        const waiting = await unapprovedAccounts(ctx.session.auth, visible, input.service);
        const found = actionsFrom(await catalog("connector_search_actions", input, ctx.abortSignal));
        const filtered = found.filter((action) => {
          const slug = String(action.service);
          if (isHiddenCatalogService(slug) && !visibleProviders.has(slug)) return false;
          return !activeExternalProviders || activeExternalProviders.has(slug);
        });
        const hints = await actionHints(team, filtered);
        return { actions: filtered.map(({ inputSchema: _input, outputSchema: _output, ...action }, index) => {
          const matches = visible.filter((account) => account.provider === action.service);
          const connected = matches.some(({ status }) => status === "active");
          return { ...action, ...hints[index], connected, accounts: accountViews(matches, audience),
            ...(!connected && waiting.some(({ provider }) => provider === action.service) && { note: ACCOUNT_NEEDS_APPROVAL }) };
        }) };
      },
    }),
    connector_list_actions: defineTool({
      description: "List connector actions for a service.",
      inputSchema: z.object({ service }),
      toModelOutput: projectOutput,
      async execute(input, ctx) {
        await requireMember(ctx.session.auth);
        const audience = await connectorAudience(ctx.session.auth);
        if (audience === "external-team") await requireExternalService(ctx.session.auth, input.service);
        if (isHiddenCatalogService(input.service) && !(await accounts(ctx.session.auth, input.service)).length) {
          return { actions: [] };
        }
        return { actions: actionsFrom(await catalog("connector_list_actions", input, ctx.abortSignal)) };
      },
    }),
    connector_get_action: defineTool({
      description: "Read an action's full connector schema and operation type before executing it.",
      inputSchema: z.object({ actionId }),
      toModelOutput: projectOutput,
      async execute(input, ctx) {
        await requireMember(ctx.session.auth);
        const audience = await connectorAudience(ctx.session.auth);
        const { action, provider } = await getAction(input.actionId, ctx.abortSignal);
        if (audience === "external-team") await requireExternalService(ctx.session.auth, provider);
        const tip = ACTION_TIPS[canonicalId(action, input.actionId)];
        return { ...(tip && { tip }), action };
      },
    }),
    connector_execute_action: defineTool({
      description: "Execute a discovered action. For conditional work, a pending prerequisite ends the check. Defer downstream reads and writes and explain the next step. In internal Slack channels use scope personal for the current speaker’s own account, team for shared work. Omit account unless a choice within that scope is needed. Never reuse a previous speaker’s account. Ask which account if unsure. In a shared Teams chat, use a team account. With no connected account, this call waits for sign-in. If other items of the request do not need that account, deliver those and offer to connect it instead of calling. Otherwise call it without scope unless the person said personal or team: in a direct chat the person picks that on the sign-in page. When an action needs approval, the person sees a card by itself. Pass language (the language the person is writing in) so a sign-in link, if one is needed, reads like the chat.",
      inputSchema: execution,
      toModelOutput: externalOutput<ActionResult | ActionFailedResult>({
        session, folder: "connectors",
        metadata: (output) => output.ok
          ? { ok: output.ok, service: output.service, account: output.account, operationType: output.operationType, ...(output.note && { note: output.note }) }
          : output,
        summarize: (output) => output.ok ? summarizeResult(output.result.output, ".result.output") : {},
      }),
      approval: {
        async request({ session, toolInput, abortSignal, callId }) {
          const input = parseToolInput(execution, toolInput);
          const audience = await connectorAudience(session.auth, input.scope);
          const { action, provider } = await getAction(input.actionId, abortSignal);
          input.input = connectorInput(action, input.input);
          try {
            const account = await resolveActionAccount(session.auth, input, provider, audience, action);
            const consent = roomConsent(session, audience, account);
            const verdict = await needsActionApproval(session.auth, account, action, input, { external: audience === "external-team", consent, project, ctx: { session, abortSignal, callId } });
            const required = (!verdict || verdict === "approved") && reviewAgain(session.turn?.id, "integration_execute", input) ? "rule" : verdict;
            if (required === "approved") return "approved";
            const decision = needsUserApproval(session.auth);
            if (required && decision !== "user-approval" && await coveredByTask(session.auth, action, input, account, audience)) return "not-applicable";
            if (required && decision !== "user-approval") {
              const asked = await askCreator(session, { callId, action, input, account, audience, required }).catch(error => {
                // A step that cannot be shown safely, or a failure of ours, is skipped as in a run that cannot ask.
                if (!(error instanceof ReviewTooLong)) console.warn("Could not ask the creator of a scheduled task about a step");
                return null;
              });
              return asked ?? decision;
            }
            // A new grant needs its own review. Validate the preview before deferring repairable schema errors to execute.
            if (!required || !account || account.status === "expired") return "not-applicable";
            if (account.status !== "active") throw new Error("Finish the sign-in already in progress.");
            const language = await approvalLocale(input.language, session.auth);
            const reason = typeof required === "object" ? required.reason : undefined;
            const canAlwaysApprove = required !== "requested" && !consent && CHAT_CONNECT_CHANNELS.has(session.auth.current!.authenticator)
              && audience !== "external-team" && Boolean(await verifiedPolicyMember(session.auth))
              // A tool already set to Auto has nothing left to allow.
              && await managesAccount(session.auth, account) && await readConnectionToolPolicy(account.id, [canonicalId(action, input.actionId), input.actionId]) !== "auto";
            const prompt = singlePrompt({ ...input, reason, account: account.label, scope: account.scope, sharedBy: account.sharedBy, channelService: consent && formatProviderName(provider), language, canAlwaysApprove, direct: audience === "direct" && !session.parent }, session.auth.current?.authenticator, action);
            if (connectorInputProblem(action, input.input)) return "not-applicable";
            const { orgId } = memberScope(session.auth)!;
            const target: ActionPin = { grant: connectorGrant(account), connectionId: account.id,
              actionId: canonicalId(action, input.actionId), rawId: input.actionId, canAlwaysApprove };
            await rememberConnectorTarget("connector-action-target", orgId, session.auth.current!.principalId,
              JSON.stringify([session.id, callId]), pinFor(prompt, JSON.stringify(target)), session);
            approvalPrompts.set(callId, prompt);
            return decision;
          } catch (error) {
            return deniedApproval(error, session.auth);
          }
        },
        async response(ctx) {
          const choice = scheduledAnswer(ctx);
          const member = choice ? { status: "allowed" as const } : sameMemberConnectorResponder(ctx);
          if (member.status !== "allowed") return member;
          const principal = ctx.request.principal!;
          const orgId = principal.attributes.orgId;
          if (typeof orgId !== "string") return { status: "rejected", reason: "A linked member is required." };
          const key = JSON.stringify([ctx.session.id, ctx.request.callId]);
          if (ctx.response.decision === "deny") {
            await consumeConnectorTarget("connector-action-target", orgId, principal.principalId, key);
          } else if (choice === "always" && await approveForTask({ current: principal }, key)) {
            return member;
          } else if (ctx.response.principal.attributes.alwaysApprove !== undefined) {
            const responder = ctx.response.principal;
            const actor = await verifiedPolicyMember({ current: responder }).catch(() => null);
            const scope = actor && actor.organizationId === orgId && responder.attributes.alwaysApprove === ctx.request.interactionId
              && await db.transaction(async tx => {
                const pin = await pendingActionPin(tx, orgId, actor.userId, key);
                if (pin?.canAlwaysApprove !== true) return null;
                const row = await lockManagedAccount(tx, actor, pin.connectionId);
                if (!row || !row.accountLabel || row.status !== "active" || !row.remoteProjectId) return null;
                const scope = row.ownerMemberId ? "personal" : "team";
                if (actor.room.audience !== "direct" && (scope === "personal" || actor.room.personalAccountsOnly)) return null;
                if (connectorGrant({ ...row, scope, label: row.accountLabel, subjectId: row.remoteUserId }) !== pin.grant) return null;
                if (await readConnectionToolPolicy(row.id, [pin.actionId, pin.rawId], tx) === "off") return null;
                if (!await approveConnectorTarget("connector-action-target", orgId, actor.userId, key, { alwaysApprove: true, tx })) return null;
                await setConnectionToolPolicy({ connectionId: row.id, actionId: pin.actionId, mode: "auto", updatedByUserId: actor.userId }, tx);
                return scope;
              });
            if (!scope) {
              rejectedApproval(responder, "stale_card");
              return { status: "rejected", reason: "This tool cannot be set to automatic on this approval. Review the account permissions." };
            }
            captureProductEvent("waka_approval_policy_changed", agentActor(responder, key), {
              ...agentDimensions(responder), scope, mode: "auto", entry_point: "approval",
            });
          } else {
            await approveConnectorTarget("connector-action-target", orgId, principal.principalId, key);
          }
          return member;
        },
        prompt: ({ input, callId }) => approvalPrompts.get(callId) ?? singlePrompt(input, channel),
      },
      async execute(request, ctx): Promise<ActionResult | ActionFailedResult> {
        const audience = await connectorAudience(ctx.session.auth, request.scope);
        const { action, provider } = await getAction(request.actionId, ctx.abortSignal);
        const input = { ...request, input: connectorInput(action, request.input) };
        const operationType = action.operationType;
        if (operationType !== "read" && operationType !== "write" && operationType !== "destructive") {
          throw new Error("The connector did not identify the action's operation type.");
        }
        let account = await resolveActionAccount(ctx.session.auth, input, provider, audience, action);
        const consent = roomConsent(ctx.session, audience, account);
        const check = (consent?: RoomConsent) => needsActionApproval(ctx.session.auth, account, action, input,
          { external: audience === "external-team", consent, project, ctx: ctx.approval ? undefined : ctx });
        const initial = await check(consent);
        const asks = initial !== "approved" && initial;
        const approval = needsUserApproval(ctx.session.auth);
        const approvedByTask = Boolean(asks) && typeof approval === "object" && await coveredByTask(ctx.session.auth, action, input, account, audience);
        const required = approvedByTask ? false : asks;
        // A run reaches this with an approval only after its creator answered the card for this very call.
        if (required && typeof approval === "object" && !ctx.approval) throw new Error(approval.reason);
        const problem = connectorInputProblem(action, input.input);
        if (problem) return { ok: false, status: "action_failed", service: provider, ...(account && !consent && { account: account.label }),
          error: "invalid_input", detail: problem };
        if (ctx.approval) {
          const { orgId } = memberScope(ctx.session.auth)!;
          const target = await consumeConnectorTarget("connector-action-target", orgId, ctx.session.auth.current!.principalId,
            JSON.stringify([ctx.session.id, ctx.callId]));
          const pin: ActionPin | null = target?.startsWith("approved:") ? JSON.parse(target.replace(/^approved:(?:always:)?/, "")) : null;
          if (!account || account.status !== "active" || !pin || pin.grant !== connectorGrant(account)
              || pin.actionId !== canonicalId(action, input.actionId) || pin.rawId !== input.actionId) {
            throw new Error("The account changed or its approval is no longer available. Request fresh approval before sending.");
          }
          rememberConsent(consent);
        } else if (required && account?.status === "active") {
          throw new Error("The connector action requires approval.");
        }
        /** This call added the account, rather than reconnecting it. */
        let added = false;
        let signedIn = false;
        if (!account) {
          if (isHiddenCatalogService(provider)) {
            throw new Error(HIDDEN_CHAT_APP_MESSAGE);
          }
          if (aisaApiConfigFromEnv(env) && preferredPlatform(provider).source !== "oomol") {
            throw new Error("Use integration_connect for a new social or advertising account.");
          }
          // No account yet: connect one in this chat, personal unless the user asked for the team's or picks it on the page.
          const defaults = await connectDefaults(ctx.session.auth, audience, provider, input.scope);
          account = await connectFromChat(ctx, { service: provider, ...defaults }, input.language);
          signedIn = true;
          added = true;
        } else {
          // Resumed after a sign-in this call started: the account is in the database now, but it was just connected.
          if (audience !== "external-team" && account.status !== "expired" && !chatConnectBlocked(ctx, provider)) {
            const keys = [
              { service: provider, scope: account.scope, callId: ctx.callId },
              // Someone who left the scope open picked it on the page.
              ...(!input.scope ? [{ service: provider, scope: account.scope, chooseScope: true, callId: ctx.callId }] : []),
              { service: provider, scope: account.scope, connectionId: account.id, callId: ctx.callId },
            ];
            for (const key of keys) {
              if ((await finishedSignIn(ctx.getToken.bind(ctx), key)) !== account.id) continue;
              signedIn = true;
              added ||= !("connectionId" in key);
            }
          }
          if (account.status === "expired") {
            if (isHiddenCatalogService(provider)) {
              throw new Error(HIDDEN_CHAT_APP_EXPIRED_MESSAGE);
            }
            if (audience === "external-team") {
              throw new Error(`This ${provider} account's sign-in expired. ${EXTERNAL_RECONNECT}`);
            }
            account = await connectFromChat(ctx, { service: provider, scope: account.scope, connectionId: account.id }, input.language);
            signedIn = true;
          }
        }
        if (account.status === "reconnecting") throw new Error("This account is being reconnected. Finish the sign-in already in progress.");
        if (account.status !== "active" || !account.connectedAccountId || !account.providerConfigId) {
          throw new Error("This account's sign-in expired. Ask the user to connect it again.");
        }
        const note = added ? await watchNote(ctx, account) : {};
        const currentConsent = signedIn ? roomConsent(ctx.session, audience, account) : consent;
        const afterSignIn = signedIn && !ctx.approval ? await check(currentConsent) : required;
        if (!ctx.approval && afterSignIn && afterSignIn !== "approved") {
          return { ok: false, service: provider, status: "action_failed", ...(!currentConsent && { account: account.label }),
            error: "Sign-in completed. The connector action requires approval for the newly connected account.", ...note };
        }
        const result = await dispatchAction(input, ctx, account, action, signedIn, currentConsent, approvedByTask, initial === "approved" || afterSignIn === "approved");
        if (audience === "external-team" && !result.ok && operationType !== "read") delete result.account;
        return { ...result, ...note };
      },
    }),
    connector_execute_batch: defineTool({
      description: "Call once for 2–20 outgoing actions or file changes in one repository using the same connected service, account and scope. " +
        "Pass one item per file or message with its final actionId and full provider input, including content. " +
        "The member selects items on one approval card. Report each success, decline or failure. Never repeat completed or declined items. Use a single actionId for one item.",
      inputSchema: connectorBatch,
      toModelOutput: externalOutput<{ ok: boolean; results: { index: number; ok: boolean; error?: string; status?: string }[] }>({
        session, folder: "connectors",
        metadata: ({ ok, results }) => ({ ok, outcomes: results.map(({ index, ok, error, status }) => ({ index, ok, error, status })) }),
      }),
      approval: {
        async request(ctx) {
          const decision = needsUserApproval(ctx.session.auth);
          if (typeof decision === "object") return decision;
          // The answer to a batch card goes to the member's own chat session, not to this run.
          if (commentRun(ctx.session.auth)) return { type: "denied", reason: "Not available for a request in a comment. Call integration_execute with one actionId for each item." };
          try {
            const input = parseToolInput(connectorBatch, ctx.toolInput);
            const { account, orgId, userId, actions, consent, audience } = await resolveBatch(input, ctx);
            const language = await approvalLocale(input.language, ctx.session.auth);
            const label = audience === "direct" || account.scope === "team" ? account.label : input.account;
            const prompt = batchPrompt({
              ...input, account: label, language, channelService: consent && formatProviderName(account.provider),
              sharedBy: account.sharedBy, direct: audience === "direct" && !ctx.session.parent,
            }, ctx.session.auth.current?.authenticator, actions);
            approvalPrompts.set(ctx.callId, prompt);
            await rememberConnectorTarget("connector-batch-target", orgId, userId, JSON.stringify([ctx.session.id, ctx.callId]), pinFor(prompt, connectorFingerprint(input, account)), ctx.session);
            return decision;
          } catch (error) {
            return deniedApproval(error, ctx.session.auth);
          }
        },
        async response(ctx) {
          const member = sameMemberConnectorResponder(ctx);
          if (member.status !== "allowed") return member;
          const principal = ctx.request.principal!;
          const orgId = principal.attributes.orgId;
          if (typeof orgId !== "string") return { status: "rejected", reason: "A linked member is required." };
          const key = JSON.stringify([ctx.session.id, ctx.request.callId]);
          if (ctx.response.decision === "deny") {
            await consumeConnectorTarget("connector-batch-target", orgId, principal.principalId, key);
          } else {
            const attrs = ctx.response.principal.attributes;
            const items = parseToolInput(connectorBatch, ctx.request.toolInput).items;
            const indices = selectedIndices(attrs.batchSelection, items.length);
            if (!indices?.length || attrs.batchInteraction !== ctx.request.interactionId) {
              rejectedApproval(ctx.response.principal, "invalid_selection");
              return { status: "rejected", reason: "Choose the items on this approval first." };
            }
            if (!await approveConnectorTarget("connector-batch-target", orgId, principal.principalId, key, { selection: indices.join(",") })) {
              rejectedApproval(ctx.response.principal, "stale_card");
              return { status: "rejected", reason: "This batch approval is no longer available. Request a fresh review." };
            }
          }
          return member;
        },
        prompt: ({ input, callId }) => approvalPrompts.get(callId) ?? batchPrompt(input, channel),
      },
      async execute(raw, ctx) {
        const decision = needsUserApproval(ctx.session.auth);
        if (typeof decision === "object") throw new Error(decision.reason);
        if (!ctx.approval) throw new Error("The connector batch requires approval.");
        const input = parseToolInput(connectorBatch, raw);
        const { account, orgId, userId, actions, consent } = await resolveBatch(input, ctx);
        const pinned = await consumeConnectorTarget("connector-batch-target", orgId, userId, JSON.stringify([ctx.session.id, ctx.callId]));
        const prefix = "approved:" + connectorFingerprint(input, account);
        // Already-approved batches from before selectable cards authorized the complete original list.
        const indices = pinned === prefix ? selectedIndices("ALL", input.items.length)
          : pinned?.startsWith(prefix + ":") ? selectedIndices(pinned.slice(prefix.length + 1), input.items.length) : null;
        if (!indices?.length) {
          throw new Error("The approval is missing, was used, or no longer matches this batch and account. Check existing results before requesting new approval.");
        }
        rememberConsent(consent);
        const results = [];
        let expired = false;
        for (const [index, item] of input.items.entries()) {
          if (!indices.includes(index + 1)) {
            results.push({ index: index + 1, actionId: item.actionId, ok: false, status: "declined" });
            continue;
          }
          if (expired || ctx.abortSignal.aborted) {
            results.push({ index: index + 1, actionId: item.actionId, ok: false, status: "not_started" });
            continue;
          }
          try {
            const result = await dispatchAction(item, ctx, account, actions.get(item.actionId)!, false, consent);
            const outcome = result.ok ? { ok: true } : { ok: false, error: result.error, detail: result.detail, guidance: result.guidance, httpStatus: result.httpStatus };
            results.push({ index: index + 1, actionId: item.actionId, ...outcome });
          } catch (error) {
            if (error instanceof TerminalAccountError) expired = true;
            results.push({ index: index + 1, actionId: item.actionId, ok: false, error: (error as Error).message });
          }
        }
        return { ok: results.every(item => item.ok || item.status === "declined"), results };
      },
    }),
    connector_connect: defineTool({
      description: "Connect or reconnect a connector account from this chat when the user asks to. The call waits for sign-in. In an internal Slack room, the sign-in card stays in the thread and opens only for the requester. " +
        "In a shared Teams chat, only team accounts can be connected; for a personal account, tell the person to ask in their private chat with Setall. " +
        "Pass account to reconnect by name. With just one expired account in scope and no other accounts, reconnect it by default. Any member can add a personal or a team account. " +
        "Pass scope only when the person said who the account is for. Otherwise omit it without asking: the person picks that on the sign-in page. " +
        "Set another to add an account even if an existing one has expired. Set missingPermission only when an action failed with scope_missing: it signs in again to an account that otherwise works. Pass language (the language the person is writing in).",
      inputSchema: connectInput,
      async execute(input, ctx) {
        requireConnectService(input.service, Boolean(input.account));
        if (input.scope === "personal" && sharedTeamsChat(ctx.session.auth) && await connectorAudience(ctx.session.auth) === "team") {
          throw new Error(await manageElsewhere(ctx.session.auth));
        }
        const audience = await connectorAudience(ctx.session.auth, input.scope);
        if (audience === "external-team") {
          throw new Error("Connecting accounts is unavailable in external channels.");
        }
        const visible = (await accounts(ctx.session.auth, input.service)).filter((account) => !input.scope || account.scope === input.scope);
        let added = false;
        let account: ConnectionAccount;
        if (input.account) {
          const matches = matchAccountsByName(visible, input.account, (item) => item.label);
          if (matches.length !== 1) {
            throw new Error(visible.length
              ? `Select an account by name and scope. Available accounts: ${JSON.stringify(accountViews(visible, audience, true))}`
              : "Select an account by name and scope.");
          }
          const [existing] = matches;
          if (isBorrowed(existing)) throw new Error(ownerOnly(existing, "reconnect", audience !== "direct"));
          if (existing.status === "reconnecting") throw new Error("This account is being reconnected. Finish the sign-in already in progress.");
          account = await connectFromChat(ctx, { service: input.service, scope: existing.scope, connectionId: existing.id, missingAccess: input.missingPermission }, input.language);
        } else {
          const { scope, chooseScope } = await connectDefaults(ctx.session.auth, audience, input.service, input.scope, input.another ? [] : visible);
          // An account a teammate shares is not this person's own connection. With the scope left open, nor is a team account they don't manage.
          const member = chooseScope && await currentMember(ctx.session.auth);
          const scoped = visible.filter((item) => !isBorrowed(item) && (!chooseScope ? item.scope === scope
            : item.scope === "personal" || Boolean(member && managesTeamAccount(member, item))));
          // The account that lacks a permission is asked for by scope only where its name stays hidden.
          const connected = input.missingPermission ? [] : scoped.filter((item) => item.status !== "expired");
          if (connected.length && !input.another) {
            // Resumed after the sign-in this call started: report the account it connected, and let eve settle that sign-in.
            const target = { service: input.service, scope, callId: ctx.callId };
            let fresh: ConnectionAccount | undefined;
            if (!chatConnectBlocked(ctx, input.service)) {
              const getToken = ctx.getToken.bind(ctx);
              // Someone who left the scope open picked it on the page, so the account now has a scope the call never named.
              const finished = (!input.scope && await finishedSignIn(getToken, { ...target, chooseScope: true })) || await finishedSignIn(getToken, target);
              fresh = connected.find((item) => item.id === finished);
              added = Boolean(fresh);
              if (!fresh) {
                for (const item of connected) {
                  if (await finishedSignIn(getToken, { ...target, scope: item.scope, connectionId: item.id }) === item.id) {
                    fresh = item;
                    break;
                  }
                }
              }
            }
            if (fresh) {
              return {
                ok: true,
                status: "connected",
                service: input.service,
                ...((audience === "direct" || fresh.scope === "team") && { account: fresh.label }),
                scope: fresh.scope,
                ...(added && await watchNote(ctx, fresh)),
              };
            }
            return { ok: true, status: "already_connected", service: input.service, accounts: accountViews(connected, audience) };
          }
          added = input.another || !scoped.length;
          if (!input.another && scoped.length > 1) {
            throw new Error(`Select an account to reconnect by name. Available accounts: ${JSON.stringify(accountViews(scoped, audience, true))}`);
          }
          const existing = input.another ? undefined : scoped[0];
          account = await connectFromChat(ctx, existing
            ? { service: input.service, scope: existing.scope, connectionId: existing.id, missingAccess: input.missingPermission }
            : { service: input.service, scope, chooseScope }, input.language);
        }
        return {
          ok: true,
          status: account.status === "active" ? "connected" : account.status,
          service: input.service,
          ...((audience === "direct" || account.scope === "team") && { account: account.label }),
          scope: account.scope,
          ...(added && await watchNote(ctx, account)),
        };
      },
    }),
    ...(!options?.scheduled ? {
      connector_list_tool_permissions: defineTool({
        description: "Check tool permissions on one connected account. Specify name and scope when ambiguous. Filter by name, ID or description. overrideMode is what someone set and effectiveMode is what applies. An effectiveMode of auto without an overrideMode is only the default: such a tool still asks before it reaches outside the company or does something that cannot be undone, and scheduled runs need approval for those steps.",
        inputSchema: permissionQuery,
        toModelOutput: projectOutput,
        async execute(raw, ctx) {
          const input = parseToolInput(permissionQuery, raw);
          const { account, canManage } = await permissionAccount(ctx.session.auth, input);
          const catalog = await connectorToolCatalog(input.service, ctx.abortSignal, env)
            .catch(() => { throw new Error("Cannot verify the connector catalog."); });
          const tools = await accountTools(account.id, catalog, departmentReader(account));
          const q = input.query?.toLowerCase();
          return { service: input.service, account: account.label, scope: account.scope, canManage,
            tools: tools.filter(tool => !q || [tool.actionId, tool.name, tool.description].some(value => value.toLowerCase().includes(q))) };
        },
      }),
      connector_update_tool_permissions: defineTool({
        description: "Change permissions only when explicitly asked. Pass exact account and scope, plus changes or resetAll. auto runs the tool when someone asks for it and in scheduled runs, ask shows a card every time, off blocks it and default clears the setting. Always requires confirmation.",
        inputSchema: permissionChange,
        availableInSubagents: false,
        approval: {
          async request(ctx) {
            try {
              const input = parseToolInput(permissionChange, ctx.toolInput);
              const { actor, changes, pin } = await permissionPlan(ctx.session.auth, input, ctx.abortSignal);
              const locale = await approvalLocale(input.language, ctx.session.auth);
              const prompt = permissionPrompt(input, changes, locale, ctx.session.auth.current!.authenticator);
              await rememberConnectorTarget("connector-permissions-target", actor.organizationId, actor.userId,
                JSON.stringify([ctx.session.id, ctx.callId]), pin, ctx.session);
              approvalPrompts.set(ctx.callId, prompt);
              return "user-approval";
            } catch (error) {
              return { type: "denied", reason: (error as Error).message };
            }
          },
          response: reviewResponse("connector-permissions-target"),
          prompt: ({ callId }) => approvalPrompts.get(callId) ?? "Permission review unavailable. Request a fresh review.",
        },
        async execute(raw, ctx) {
          if (!ctx.approval) throw new Error("Tool permission changes require approval.");
          const input = parseToolInput(permissionChange, raw);
          const { actor, account, updates, previous, pin } = await permissionPlan(ctx.session.auth, input, ctx.abortSignal);
          const key = JSON.stringify([ctx.session.id, ctx.callId]);
          const target = await consumeConnectorTarget("connector-permissions-target", actor.organizationId, actor.userId, key);
          if (target !== "approved:" + pin) throw new Error("The account or changes no longer match the approval.");
          await db.transaction(async tx => {
            const row = await lockManagedAccount(tx, actor, account.id);
            if (!row || row.accountLabel !== account.label || row.ownerMemberId !== (account.scope === "team" ? null : actor.memberId)
              || row.connectedAccountId !== account.connectedAccountId || row.providerConfigId !== account.providerConfigId
              || JSON.stringify([...await listConnectionToolPolicies(account.id, tx)]) !== JSON.stringify([...previous])) {
              throw new Error("The account or permissions changed. Request fresh approval.");
            }
            if (input.resetAll) await resetConnectionToolPolicies(account.id, tx);
            else await bulkSetConnectionToolPolicies({ connectionId: account.id, updates, updatedByUserId: actor.userId }, tx);
          });
          captureProductEvent("waka_approval_policy_changed", agentActor(ctx.session.auth.current, key), {
            ...agentDimensions(ctx.session.auth.current), scope: account.scope, mode: policyMetric(updates), entry_point: "chat",
          });
          return { ok: true, service: input.service, scope: account.scope, account: account.label, updates };
        },
      }),
      connector_manage_account: defineTool({
        description: "Only on explicit request. Rename accounts, share yours with named teammates or the whole team (share_team), remove_teammate, leave_shared, or take a team account back (make_personal). comment_requests: turn on or off that Setall answers when the requester writes @Setall in a comment on a Google Docs, Sheets or Slides file, through their own googledrive account. Admins can open or close external access on team accounts. Requester confirms.",
        inputSchema: manageAccountInput,
        availableInSubagents: false,
        toModelOutput: projectOutput,
        approval: reviewedApproval("connector-account-target", async (toolInput, { session, abortSignal }) => {
          const parsed = manageAccountInput.safeParse(toolInput);
          if (!parsed.success || (parsed.data.action === "rename" && !parsed.data.renames)) {
            throw new Error(`Invalid account request. To rename, provide a service and 1–20 accounts with exact names, scopes and new names of 1–${ACCOUNT_LABEL_MAX} characters. To share, provide one account and 1–${CONNECTION_SHARE_LIMIT} teammates. Other actions need one account.`);
          }
          const input = parsed.data;
          const actor = await accountActor(session);
          const channel = session.auth.current!.authenticator;
          const [name, locale] = await Promise.all([serviceName(input.service, abortSignal), approvalLocale(input.language, session.auth)]);
          if (input.action === "rename") {
            const { targets, pin } = await renamePlan(actor, { service: input.service, renames: input.renames! });
            return { actor, pin, prompt: renamePrompt(name, targets, locale, channel), check: {
              action: "rename_accounts", locale, reaches: "only colleagues in the team",
              description: "Changes the name a connected account has in Setall. Nothing changes in the connected app.",
              input: { accounts: targets.map(({ from, to }) => ({ account: `${name} · ${from}`, "new name": to })) },
            } };
          }
          const labels = SETTINGS_LABELS[locale];
          /** What the Integrations page saves at once. It confirms sharing with the whole team and leaving a shared account. External channels and file comments reach outsiders. */
          const atOnce = (label: string, change: Record<string, unknown>, people?: number) => ({ check: {
            action: input.action + "_account", locale, people, reaches: "only colleagues in the team",
            description: "Changes one setting of a connected account in Setall. The account stays connected, and the setting can be changed again.",
            input: { account: `${name} · ${label}`, ...change },
          } });
          if (input.action === "share_team" || input.action === "make_personal") {
            const { target, scope, grants, pin } = await scopePlan(actor, input);
            const whole = scope === "team", department = target.accessScope === "department";
            const now = department ? labels.myDepartment : whole ? grants.length ? `${labels.onlyMe} + ${grants.length}` : labels.onlyMe : labels.wholeTeam;
            return { actor, pin, ...(!whole && atOnce(target.label, { "who can use it": { now: department ? "the person's department" : "the whole team", new: "only the person who asks" } })), prompt: settingsPrompt("accountAccess", [
              { to: `${name} · ${target.label}` },
              { label: labels.viewers, from: now, to: whole ? labels.wholeTeam : labels.onlyMe },
              ...(whole ? [labels.teamGrant, DICTIONARY[locale][accountContentNotice(input.service)]] : department ? [] : [labels.takeBack]),
            ], locale, channel) };
          }
          if (input.action === "share" || input.action === "remove_teammate") {
            const { target, recipients, existing, pin } = await sharePlan(actor, input);
            if (input.action === "remove_teammate") return { actor, pin, ...atOnce(target.label, { "no longer usable by": recipients[0]! }), prompt: settingsPrompt("accountAccess", [
              { to: `${name} · ${target.label}` }, { to: recipients[0]!.email }, { label: labels.status, from: labels.on, to: labels.off },
            ], locale, channel) };
            return { actor, pin, ...atOnce(target.label, { "also usable by": recipients }, recipients.length), prompt: sharePrompt(DICTIONARY[locale][accountContentNotice(input.service)], name, target.label, recipients, existing, locale, channel) };
          }
          if (input.action === "close_external_access" || input.action === "open_external_access") {
            const open = input.action === "open_external_access";
            const { target, pin } = await externalPlan(actor, input);
            return { actor, pin, ...(!open && atOnce(target.label, { "usable in channels with people outside the company": { now: "yes", new: "no" } })), prompt: settingsPrompt(open ? "team" : "closeAccount", [
              { to: `${name} · ${target.label}` }, { label: labels.externalChannels, from: open ? labels.off : labels.on, to: open ? labels.on : labels.off },
              ...(open ? [labels.externalWarning] : []),
            ], locale, channel) };
          }
          if (input.action === "comment_requests") {
            const { target, enabled, pin } = await commentPlan(actor, input);
            const labels = SETTINGS_LABELS[locale], [from, to] = enabled ? [labels.off, labels.on] : [labels.on, labels.off];
            return { actor, pin, ...(!enabled && atOnce(target.label, { "answers comments in Google files": { now: "yes", new: "no" } })), prompt: settingsPrompt("commentRequests", [
              { to: `${name} · ${target.label}` }, { label: labels.commentRequests, from, to }, ...(enabled ? [labels.commentRequestsNote] : []),
            ], locale, channel) };
          }
          const { target, pin } = await leavePlan(actor, input);
          return { actor, pin, prompt: leaveSharedPrompt(name, target.label, target.sharedBy ?? "", locale, channel) };
        }),
        async execute(raw, ctx) {
          const input = parseToolInput(manageAccountInput, raw);
          const { service, renames } = input;
          const actor = await accountActor(ctx.session);
          const requireSamePlan = await claimReview("connector-account-target", actor, ctx);
          const changed = async (result: { ok: true } | { ok: false; error: string }, label: string) => {
            if (!result.ok) throw new Error(`Nothing was changed (${result.error}). Check the account and request fresh approval.`);
            return { ok: true, service, serviceName: await serviceName(service, ctx.abortSignal), account: label };
          };
          if (input.action === "share_team" || input.action === "make_personal") {
            const { target, scope, pin } = await scopePlan(actor, input);
            requireSamePlan(pin);
            return { ...await changed(await updateServiceAccountScope(actor, service, target.id, scope, target.accessScope), target.label), scope };
          }
          if (input.action === "share" || input.action === "remove_teammate") {
            const { target, recipients, existing, current, memberIds, pin } = await sharePlan(actor, input);
            requireSamePlan(pin);
            const result = await shareServiceAccount(actor, service, target.id, memberIds, { connectedAccountId: target.connectedAccountId, memberIds: current });
            if (input.action === "remove_teammate") return { ...await changed(result, target.label), removed: recipients[0]!.email };
            return { ...await changed(result, target.label), sharedWith: [...existing, ...recipients].map(({ name, email }) => ({ name, email })) };
          }
          if (input.action === "leave_shared") {
            const { target, pin } = await leavePlan(actor, input);
            requireSamePlan(pin);
            return { ...await changed(await leaveSharedAccount(actor, service, target.id), target.label), removedFromList: true };
          }
          if (input.action === "close_external_access" || input.action === "open_external_access") {
            const open = input.action === "open_external_access";
            const { target, pin } = await externalPlan(actor, input);
            requireSamePlan(pin);
            return { ...await changed(await updateServiceAccountExternalAccess(actor, service, target.id, open), target.label), allowExternalChannels: open };
          }
          if (input.action === "comment_requests") {
            const { target, enabled, pin } = await commentPlan(actor, input);
            requireSamePlan(pin);
            return { ...await changed(await updateCommentRequests(actor, service, target.id, enabled, target.connectedAccountId), target.label), commentRequests: enabled };
          }
          if (!renames) throw new Error("List the accounts to rename.");
          const renamed = await db.transaction(async tx => {
            const { targets, pin } = await renamePlan(actor, { service, renames }, tx);
            requireSamePlan(pin);
            async function rename(id: string, label: string) {
              const result = await renameServiceAccount(actor, service, id, label, tx);
              if (!result.ok) throw new Error(`No accounts were renamed (${result.error}). Check the names and request fresh approval.`);
            }
            // Free occupied destinations inside the transaction so chains and swaps respect the unique index.
            const destinations = new Set(targets.map(t => t.to));
            for (const target of targets) {
              if (destinations.has(target.from)) await rename(target.id, randomUUID());
            }
            for (const target of targets) await rename(target.id, target.to);
            return targets.map(({ from, to, scope }) => ({ from, to, scope }));
          });
          captureProductEvent("waka_connector_accounts_renamed", agentActor(ctx.session.auth.current, JSON.stringify([ctx.session.id, ctx.callId])), { batch_size: renamed.length });
          return { ok: true, service, serviceName: await serviceName(service, ctx.abortSignal), renamed };
        },
      }),
      connector_disconnect: defineTool({
        description: "Disconnect a connected third-party integration account (for example Linear or Gmail) when the user explicitly asks to. " +
          "Always pass the exact account name and scope (personal or team). Always asks the requester to confirm first, showing the service, account name and scope. " +
          "Members can disconnect their own personal accounts and the team accounts they connected; team admins can disconnect any team account. " +
          "Pass language (the language the person is writing in). Do not use this for chat apps like Telegram or Slack. " +
          "If an earlier disconnect approval was withdrawn, ignored, or denied, never call this tool again unless the user explicitly asks to disconnect again.",
        inputSchema: disconnectInput,
        approval: {
          async request({ toolInput, session, abortSignal, callId }) {
            try {
              const input = parseToolInput(disconnectInput, toolInput);
              if (!project) return { type: "denied", reason: "Connector execution credentials are missing. The account could not be disconnected." };
              const resolved = await resolveDisconnectTarget(session.auth, input);
              if (!resolved.ok) return { type: "denied", reason: resolved.reason };
              const [displayName, locale] = await Promise.all([
                serviceName(input.service, abortSignal),
                input.language ? Promise.resolve(input.language) : memberLocale(resolved.actor.userId),
              ]);
              if (callId) {
                await rememberConnectorTarget("connector-disconnect-target", resolved.actor.organizationId, resolved.actor.userId, JSON.stringify([session.id, callId]), connectorGrant(resolved.target), session);
              }
              disconnectPreviews.set(disconnectPreviewKey(input), {
                displayName,
                account: resolved.target.label,
                scope: resolved.target.scope,
                locale,
              });
              return needsUserApproval(session.auth);
            } catch (error) {
              return { type: "denied", reason: (error as Error).message };
            }
          },
          async response(ctx) {
            const member = sameMemberConnectorResponder(ctx);
            if (member.status !== "allowed" || ctx.response.decision === "deny") return member;
            const principal = ctx.request.principal!;
            const orgId = principal.attributes.orgId;
            const key = JSON.stringify([ctx.session.id, ctx.request.callId]);
            // Settle a valid answer even if its pin expired. A rejected response would
            // park the user at a dead card. Only a live pin can pass the execute check.
            if (typeof orgId === "string") await approveConnectorTarget("connector-disconnect-target", orgId, principal.principalId, key);
            return member;
          },
          prompt({ input }) {
            const cached = disconnectPreviews.get(disconnectPreviewKey(input));
            if (cached) return disconnectPrompt(cached);
            return disconnectPrompt({
              displayName: input.service,
              account: input.account ?? input.service,
              scope: input.scope ?? "personal",
              locale: input.language ?? "en",
            });
          },
        },
        async execute(input, ctx) {
          if (!ctx.approval) throw new Error("Disconnecting a connector account requires user confirmation.");
          const resolved = await resolveDisconnectTarget(ctx.session.auth, input);
          if (!resolved.ok) throw new Error(resolved.reason);
          const pinned = ctx.callId
            ? await consumeConnectorTarget("connector-disconnect-target", resolved.actor.organizationId, resolved.actor.userId, JSON.stringify([ctx.session.id, ctx.callId]))
            : null;
          if (pinned !== "approved:" + connectorGrant(resolved.target)) {
            throw new Error(`The ${input.service} account "${resolved.target.label}" changed while waiting for confirmation and was not disconnected.`);
          }
          const result = await disconnectConnectorAccount(resolved.actor, input.service, resolved.target.id, project, resolved.target.connectedAccountId);
          if (!result.ok) {
            if (result.error === "forbidden_role") {
              throw new Error(teamManagersOnly(resolved.target, "disconnect"));
            }
            if (result.error === "not_found") {
              throw new Error(`The ${input.service} account "${resolved.target.label}" is already disconnected.`);
            }
            if (result.error === "connection_changed") {
              throw new Error(`The ${input.service} account "${resolved.target.label}" changed while disconnecting. Please check and try again.`);
            }
            throw new Error(`Could not disconnect ${input.service} (${result.error}).`);
          }
          captureConversion("waka_connector_disconnected", resolved.actor.userId, undefined, {
            org_id: resolved.actor.organizationId, connector: input.service, source: "agent",
          });
          return {
            ok: true,
            status: "disconnected",
            service: input.service,
            serviceName: await serviceName(input.service, ctx.abortSignal),
            account: resolved.target.label,
            scope: resolved.target.scope,
          };
        },
      }),
    } : {}),
  };
  async function readThread(ctx: ToolContext, expected: ConnectionAccount, threadId: string) {
    const input = { actionId: "gmail.fetch_message_by_thread_id", input: { threadId } };
    const { action, provider } = await getAction(input.actionId, ctx.abortSignal);
    const auth = ctx.session.auth;
    const account = (await accounts(auth, "gmail", expected.scope)).find(a => a.status === "active" &&
      !isBorrowed(a) && connectorGrant(a) === connectorGrant(expected));
    if (!account || provider !== "gmail" || action.operationType !== "read") throw new Error("Thread unavailable.");
    const consent = roomConsent(ctx.session, await connectorAudience(auth, account.scope), account);
    if (await needsActionApproval(auth, account, action, input, { consent })) throw new Error("Read requires approval.");
    const result = await dispatchAction(input, ctx, account, action, false, consent);
    const messages = result.ok && record(result.result.output)?.messages;
    if (!Array.isArray(messages)) throw new Error("Could not read this thread.");
    return messages as unknown[];
  }
  return { tools, readThread, taskActions: { review: reviewTaskActions, kept: keptTaskActions } };
}

export async function connectorsForTurn(ctx: DynamicContext) {
  const scope = memberScope(ctx.session.auth);
  if (!scope) return null;
  const room = await connectorRoom(ctx.session.auth, ctx);
  if (!room.teamAllowed) return null;
  const external = room.audience === "external";
  if (external) {
    if (room.personalAccountsOnly && !channelEvent(ctx.session.auth)) return null;
    const hasExternal = await ctx.memo(["external-connectors", scope.orgId, ctx.turn?.id ?? null], async () => {
      const visible = await chatConnectionAccounts(scope.orgId, null, false, undefined, true);
      return visible.some((account) => account.status === "active");
    });
    if (!hasExternal && !channelEvent(ctx.session.auth)) return null;
  }
  const scheduled = scheduledTurn(ctx);
  const tools = connectorTools(process.env, ctx.session, { scheduled });
  const teamsRoom = !external && sharedTeamsChat(ctx.session.auth);
  if (!tools || (!external && !teamsRoom && !ctx.session.auth.current?.attributes.webAudience)) return tools;
  return {
    connector_search_actions: tools.connector_search_actions,
    connector_list_actions: tools.connector_list_actions,
    connector_get_action: tools.connector_get_action,
    connector_execute_action: tools.connector_execute_action,
    connector_execute_batch: tools.connector_execute_batch,
    ...(teamsRoom && !scheduled && {
      connector_connect: tools.connector_connect,
      connector_disconnect: tools.connector_disconnect,
      connector_manage_account: tools.connector_manage_account,
      connector_list_tool_permissions: tools.connector_list_tool_permissions,
      connector_update_tool_permissions: tools.connector_update_tool_permissions,
    }),
  };
}
