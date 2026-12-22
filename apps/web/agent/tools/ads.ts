import { db } from "@waka/db";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { approveConnectorTarget, consumeConnectorTarget, rememberConnectorTarget } from "../../lib/connector-approval-target";
import type { Locale } from "../../lib/locale";
import { adsApprovalPrompt, adsDisconnectPrompt, adsPlatformName } from "../lib/ads-approval-copy";
import { adsCallFingerprint, adsCardFacts, adsOperationDetail, prepareAdsCall, searchAdsOperations, type AdsCallInput, type PreparedAdsCall } from "../lib/ads-catalog";
import {
  AdsApiError,
  adsConfigFromEnv,
  adsRequest,
  cachedAdsCatalog,
  CONNECTION_ID,
  findOrgProfileId,
  listOrgConnections,
  loadAdsCatalog,
  orgProfileId,
  ownedConnection,
  parseConnection,
  type AdsConnection,
} from "../lib/ads-client";
import { chatAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { externalOutput, SEARCH_INLINE_RESULT_CHARS, summarizeResult, type OutputSession } from "../lib/external-output";
import {
  CALL_FAILED,
  isExternalSlackSender,
  memberScope,
  needsUserApproval,
  parseToolInput,
  record,
  requireMember,
  sameMemberConnectorResponder,
  WRITE_UNKNOWN,
  type MemberAuth,
} from "../lib/tool-support";

const language = z.enum(["zh", "en", "pt-BR", "de"]).optional()
  .describe("The language the person is writing in, for the approval card.");
const connectionId = z.string().regex(CONNECTION_ID).describe("A connection (adc_...) from ads_list_connections.");
const executeInput = z.object({
  operationId: z.string().trim().min(1).max(120),
  connectionId,
  pathParams: z.record(z.string(), z.union([z.string().max(500), z.number()])).optional(),
  query: z.record(z.string(), z.unknown()).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
  startDelivery: z.boolean().optional()
    .describe("true only when the member explicitly asked to turn delivery on now. Without it Waka creates and keeps things paused."),
  language,
}).strict();
// X Ads needs a connected X account on the team's profile, which Waka does not set up.
const CONNECT_PLATFORMS = ["meta", "instagram", "tiktok", "google", "linkedin", "pinterest", "reddit", "microsoft"] as const;
const connectInput = z.object({
  platform: z.enum(CONNECT_PLATFORMS).optional().describe("instagram signs in with Instagram and makes a meta connection."),
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/).optional()
    .describe("The sessionId of a sign-in this tool started, to check whether the admin finished it."),
  adAccountIds: z.array(z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)).min(1).max(50).optional()
    .describe("Limit the connection to these platform ad account IDs."),
  force: z.boolean().optional().describe("Start a new sign-in even when the platform is already connected."),
}).strict();
const disconnectInput = z.object({ connectionId, language }).strict();

const NOT_CONNECTED = "No ad account is connected for this team yet. A team admin can connect one with ads_connect in a direct chat with Waka.";
const DISCONNECT_DIRECT_ONLY = "A team admin disconnects ad accounts in a direct chat with Waka (web chat or a direct message), not in a shared channel.";

type Team = { orgId: string; userId: string | null; memberId: string | null; profileId: string };
type ExecuteResult =
  | { ok: true; operationId: string; effect: string; httpStatus: number; connectionId: string; platform: string; delivery?: "on" | "paused"; appliedDefaults?: Record<string, string>; result: unknown }
  | { ok: false; status: string; operationId: string; error: string; code?: string; httpStatus?: number; param?: string };

function connectionName(connection: AdsConnection) {
  return connection.displayName ?? connection.username ?? connection.id;
}

function connectionView(connection: AdsConnection) {
  return {
    connectionId: connection.id, platform: connection.platform, platformName: adsPlatformName(connection.platform),
    name: connectionName(connection), status: connection.status,
  };
}

/** Ad accounts have no External switch like connected accounts and custom MCP servers, so Slack Connect channels get none. */
function adsAudience(room: Awaited<ReturnType<typeof chatAudience>>) {
  return room.teamAllowed && !room.personalAccountsOnly && room.audience !== "external";
}

function readFailure(error: unknown): never {
  if (error instanceof AdsApiError) throw new Error(`AIsa Ads: ${error.message} (${error.code}). ${CALL_FAILED}`);
  throw error;
}

function pinKey(session: { id: string }, callId: string) {
  return JSON.stringify([session.id, callId]);
}

/** Only the requester's own approval marks the pinned target as executable; a recheck on resume does not. */
function approvePinnedTarget(prefix: "ads-execute-target" | "ads-disconnect-target") {
  return async (ctx: Parameters<typeof sameMemberConnectorResponder>[0] & {
    session: { id: string };
    request: { callId: string };
    response: { decision: string };
  }) => {
    const member = sameMemberConnectorResponder(ctx);
    if (member.status !== "allowed" || ctx.response.decision === "deny") return member;
    const principal = ctx.request.principal!;
    const orgId = principal.attributes.orgId;
    if (typeof orgId === "string") await approveConnectorTarget(prefix, orgId, principal.principalId, pinKey(ctx.session, ctx.request.callId));
    return member;
  };
}

export function adsTools(env: NodeJS.ProcessEnv = process.env, session?: OutputSession, options?: { scheduled?: boolean }) {
  const config = adsConfigFromEnv(env);
  if (!config) return null;
  const output = externalOutput({ session, folder: "ads" });
  // Eve's prompt hook is synchronous. The request hook prepares each card first.
  const prompts = new Map<string, string>();
  const channel = session?.auth.current?.authenticator;
  async function member(auth: MemberAuth) {
    const scope = await requireMember(auth);
    if (!adsAudience(await chatAudience(auth))) throw new Error("The team's ad accounts are unavailable in this chat.");
    return scope;
  }

  /** The team with its AIsa profile, or null before an admin connects the first ad account. */
  async function findTeam(auth: MemberAuth, signal: AbortSignal): Promise<Team | null> {
    const scope = await member(auth);
    let profileId: string | null;
    try {
      profileId = await findOrgProfileId(config!, scope.orgId, signal);
    } catch (error) {
      readFailure(error);
    }
    return profileId ? { ...scope, profileId } : null;
  }

  async function team(auth: MemberAuth, signal: AbortSignal): Promise<Team> {
    const found = await findTeam(auth, signal);
    if (!found) throw new Error(NOT_CONNECTED);
    return found;
  }

  async function connectingTeam(auth: MemberAuth, signal: AbortSignal): Promise<Team> {
    const scope = await member(auth);
    try {
      return { ...scope, profileId: await orgProfileId(config!, scope.orgId, signal) };
    } catch (error) {
      readFailure(error);
    }
  }

  async function isTeamAdmin(scope: Pick<Team, "orgId" | "userId" | "memberId">) {
    if (!scope.userId || !scope.memberId) return false;
    const member = await db.query.member.findFirst({
      where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
      columns: { role: true },
    }).then((row) => row ?? null);
    return Boolean(member && isOrgAdminRole(member.role));
  }

  async function approvalLocale(input: Locale | undefined, auth: MemberAuth) {
    const userId = auth.current?.attributes.userId;
    return input ?? (typeof userId === "string" ? await memberLocale(userId) : "en");
  }

  /** Never the model's word: the connection is read back and must sit on this team's profile. */
  async function teamConnection(owner: Team, id: string, signal: AbortSignal) {
    let connection: AdsConnection | null;
    try {
      connection = await ownedConnection(config!, owner.orgId, owner.profileId, id, signal);
    } catch (error) {
      readFailure(error);
    }
    if (!connection) throw new Error("This ad connection is not one of this team's. Use a connectionId from ads_list_connections.");
    if (connection.status === "disconnected") throw new Error("This ad connection is disconnected. A team admin can connect it again with ads_connect.");
    return connection;
  }

  async function prepare(input: AdsCallInput, signal: AbortSignal) {
    let catalog;
    try {
      catalog = await loadAdsCatalog(config!, signal);
    } catch (error) {
      readFailure(error);
    }
    const operation = catalog.byId.get(input.operationId);
    if (!operation) throw new Error(`Unknown AIsa Ads operation "${input.operationId}". Find one with ads_search_operations.`);
    const call = prepareAdsCall(operation, input);
    return { call, change: call.effect === "write" || call.effect === "spend" };
  }

  /** Changes come only from a member's own interactive chat; scheduled runs and Slack guests stop here. */
  function changeBlocked(auth: MemberAuth) {
    const decision = needsUserApproval(auth);
    if (typeof decision === "object") return decision.reason;
    if (isExternalSlackSender(auth)) return "Ad changes can be requested only by a team member.";
    if (auth.current?.principalType !== "user") return "Ad changes need a team member's own chat.";
    return null;
  }

  async function adAccount(call: PreparedAdsCall, connection: AdsConnection, orgId: string, signal: AbortSignal) {
    const id = typeof call.body?.adAccountId === "string" ? call.body.adAccountId : call.query.get("adAccountId");
    const query = new URLSearchParams({ connectionId: connection.id, inScopeOnly: "true", ...(id && { adAccountId: id }) });
    try {
      const { body } = await adsRequest(config!, { method: "GET", path: "/apis/v1/ads/accounts", query, orgId, signal });
      const list = record(body)?.accounts;
      const accounts = (Array.isArray(list) ? list : []).map(record).filter((item): item is Record<string, unknown> => item !== null);
      const match = id ? accounts.find((item) => item.id === id) : accounts.length === 1 ? accounts[0] : undefined;
      if (typeof match?.id !== "string") return null;
      const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : null);
      return {
        id: match.id, name: text(match.name),
        currency: typeof match.currency === "string" && /^[A-Z]{3}$/.test(match.currency) ? match.currency : null,
        timeZone: text(match.timezoneName) ?? text(match.timezone),
      };
    } catch (error) {
      if (signal.aborted) throw error;
      return null;
    }
  }

  function fallbackPrompt(raw: unknown, locale: Locale) {
    const input = executeInput.safeParse(raw);
    const operation = input.success ? cachedAdsCatalog(config!)?.byId.get(input.data.operationId) : undefined;
    if (!input.success || !operation) throw new Error("The approval details are unavailable. Ask the member to request the change again.");
    const call = prepareAdsCall(operation, input.data);
    return adsApprovalPrompt({ call, facts: adsCardFacts(call), platform: "AIsa Ads", connection: input.data.connectionId, language: locale }, channel);
  }

  return {
    ads_list_connections: defineTool({
      description: "List this team's connected ad accounts (Meta, Google, TikTok and other ad platforms) and their connectionId.",
      inputSchema: z.object({ platform: z.string().regex(/^[a-z]{1,20}$/).optional() }).strict(),
      toModelOutput: output,
      async execute(input, ctx) {
        const owner = await findTeam(ctx.session.auth, ctx.abortSignal);
        let connections: AdsConnection[] = [];
        try {
          if (owner) connections = await listOrgConnections(config, owner.orgId, owner.profileId, ctx.abortSignal, input.platform);
        } catch (error) {
          readFailure(error);
        }
        return {
          connections: connections.map(connectionView),
          ...(!connections.length && { hint: NOT_CONNECTED }),
        };
      },
    }),
    ads_search_operations: defineTool({
      description: "Find AIsa Ads operations (campaigns, ad sets, ads, creatives, audiences, budgets, reports and more) by keyword. " +
        "Each result says whether it reads, writes or can spend money.",
      inputSchema: z.object({
        q: z.string().trim().min(1).max(200),
        platform: z.string().regex(/^[a-z]{1,20}$/).optional(),
        effect: z.enum(["read", "write", "spend"]).optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }).strict(),
      toModelOutput: externalOutput({ session, folder: "ads", inlineLimit: SEARCH_INLINE_RESULT_CHARS }),
      async execute(input, ctx) {
        await member(ctx.session.auth);
        let catalog;
        try {
          catalog = await loadAdsCatalog(config, ctx.abortSignal);
        } catch (error) {
          readFailure(error);
        }
        const operations = searchAdsOperations(catalog, input.q, { platform: input.platform, effect: input.effect, limit: input.limit ?? 10 });
        return { operations, hint: "Read an operation's inputs with ads_get_operation before running it with ads_execute." };
      },
    }),
    ads_get_operation: defineTool({
      description: "Read one AIsa Ads operation's inputs, effect and rules before running it with ads_execute.",
      inputSchema: z.object({ operationId: z.string().trim().min(1).max(120) }).strict(),
      toModelOutput: output,
      async execute(input, ctx) {
        await member(ctx.session.auth);
        let catalog;
        try {
          catalog = await loadAdsCatalog(config, ctx.abortSignal);
        } catch (error) {
          readFailure(error);
        }
        const operation = catalog.byId.get(input.operationId);
        if (!operation) throw new Error(`Unknown AIsa Ads operation "${input.operationId}". Find one with ads_search_operations.`);
        return { operation: adsOperationDetail(operation) };
      },
    }),
    ads_execute: defineTool({
      description: "Run one AIsa Ads operation on one of this team's ad connections. Find it with ads_search_operations and read its inputs with ads_get_operation first. " +
        "Pass connectionId from ads_list_connections, never profileId or accountId. Money amounts are whole units of the ad account's currency (50 means 50.00, not cents); " +
        "dates without an offset are in the ad account's time zone. Reads run directly. Changes wait for the requesting member's approval card, and scheduled tasks cannot make them. " +
        "Waka creates campaigns, ad sets and ads paused: set startDelivery: true only when the member explicitly asked to start delivery now. " +
        "If a result says outcome_unknown, never run it again; check with a read first. If an approval was withdrawn or denied, do not ask again unless the member does. " +
        "Pass language (the language the person is writing in).",
      inputSchema: executeInput,
      toModelOutput: externalOutput<ExecuteResult>({
        session, folder: "ads",
        metadata: (result) => result.ok
          ? { ok: true, operationId: result.operationId, effect: result.effect, httpStatus: result.httpStatus, delivery: result.delivery }
          : result,
        summarize: (result) => result.ok ? summarizeResult(result.result) : {},
      }),
      approval: {
        async request({ session: current, toolInput, abortSignal, callId }) {
          try {
            const input = parseToolInput(executeInput, toolInput);
            const { call, change } = await prepare(input, abortSignal);
            if (!change) return "not-applicable";
            const blocked = changeBlocked(current.auth);
            if (blocked) return { type: "denied", reason: blocked };
            const owner = await team(current.auth, abortSignal);
            if (!owner.userId || !callId) return { type: "denied", reason: "Ad changes need a team member's own chat." };
            const connection = await teamConnection(owner, input.connectionId, abortSignal);
            const facts = adsCardFacts(call);
            const [locale, account] = await Promise.all([
              approvalLocale(input.language, current.auth),
              facts.money.length || facts.schedule.length || call.effect === "spend" ? adAccount(call, connection, owner.orgId, abortSignal) : null,
            ]);
            prompts.set(callId, adsApprovalPrompt({
              call, facts, platform: connection.platform, connection: connectionName(connection), account, language: locale,
            }, current.auth.current?.authenticator));
            await rememberConnectorTarget("ads-execute-target", owner.orgId, owner.userId, pinKey(current, callId), adsCallFingerprint(call, connection));
            return "user-approval";
          } catch (error) {
            return { type: "denied", reason: (error as Error).message };
          }
        },
        response: approvePinnedTarget("ads-execute-target"),
        prompt: ({ input, callId }) => prompts.get(callId) ?? fallbackPrompt(input, input.language ?? "en"),
      },
      async execute(raw, ctx): Promise<ExecuteResult> {
        const input = parseToolInput(executeInput, raw);
        const { call, change } = await prepare(input, ctx.abortSignal);
        if (change) {
          const blocked = changeBlocked(ctx.session.auth);
          if (blocked) throw new Error(blocked);
          if (!ctx.approval) throw new Error("This ad change needs the requesting member's approval.");
        }
        const owner = await team(ctx.session.auth, ctx.abortSignal);
        const connection = await teamConnection(owner, input.connectionId, ctx.abortSignal);
        if (change) {
          if (!owner.userId) throw new Error("Ad changes need a team member's own chat.");
          const pinned = await consumeConnectorTarget("ads-execute-target", owner.orgId, owner.userId, pinKey(ctx.session, ctx.callId));
          if (pinned !== "approved:" + adsCallFingerprint(call, connection)) {
            throw new Error("The approval is missing, was used, or no longer matches this change. Nothing was sent. Ask the member to review it again.");
          }
        }
        const base = { operationId: call.operation.operationId };
        try {
          const { httpStatus, body } = await adsRequest(config, {
            method: call.operation.method, path: call.path, query: call.query, body: call.body,
            confirmSpend: call.effect === "spend", change, orgId: owner.orgId, signal: ctx.abortSignal,
          });
          return {
            ok: true, ...base, effect: call.effect, httpStatus, connectionId: connection.id, platform: connection.platform,
            ...(call.startsDelivery !== null && { delivery: call.startsDelivery ? "on" as const : "paused" as const }),
            ...(Object.keys(call.defaults).length && { appliedDefaults: call.defaults }),
            result: body,
          };
        } catch (error) {
          if (!(error instanceof AdsApiError)) throw error;
          const detail = { code: error.code, ...(error.httpStatus && { httpStatus: error.httpStatus }), ...(error.param && { param: error.param }) };
          if (error.outcome === "unknown") {
            return { ok: false, status: "outcome_unknown", ...base, ...detail, error: `${error.message} ${WRITE_UNKNOWN} Do not run it again; check the current state with a read operation first.` };
          }
          if (call.effect === "read") readFailure(error);
          if (error.code === "confirmation_required") {
            return {
              ok: false, status: "confirmation_required", ...base, ...detail,
              error: "AIsa Ads treats this change as one that can spend money. Nothing was sent. Ask the member whether to start delivery now; only if they say so, call again with startDelivery: true for a new approval.",
            };
          }
          const failed = error.httpStatus === 404 ? "not_found" : error.httpStatus === 429 || (error.httpStatus ?? 500) >= 500 ? "failed" : "rejected";
          return { ok: false, status: failed, ...base, ...detail, error: `${error.message} Nothing was changed.` };
        }
      },
    }),
    ...(!options?.scheduled ? {
      ads_connect: defineTool({
        description: "Connect an ad platform account (Meta, Google, TikTok, LinkedIn, Pinterest, Reddit or Microsoft) for the team. Team admins only, in a direct chat with Waka. " +
          "Returns a private sign-in link for the admin. After they say they finished, call again with the sessionId to confirm the connection.",
        inputSchema: connectInput,
        toModelOutput: output,
        async execute(input, ctx) {
          const auth = ctx.session.auth;
          const scope = await requireMember(auth);
          if (auth.current?.principalType !== "user" || !scope.userId) throw new Error("Connecting an ad account needs a team admin's own chat.");
          if (!await isTeamAdmin(scope)) {
            return { ok: false, status: "admin_required", error: "Only a team admin can connect the team's ad accounts. Ask a team admin to do it." };
          }
          if ((await chatAudience(auth)).audience !== "direct") {
            return { ok: false, status: "direct_chat_required", error: "The sign-in link is private. Ask the admin to message Waka directly (web chat or a direct message) to connect the ad account." };
          }
          const owner = await connectingTeam(auth, ctx.abortSignal);
          try {
            if (input.sessionId) {
              const { body } = await adsRequest(config, { method: "GET", path: `/apis/v1/ads/connect/sessions/${input.sessionId}`, orgId: owner.orgId, signal: ctx.abortSignal });
              const state = typeof record(body)?.state === "string" ? String(record(body)!.state) : "unknown";
              const made = record(body)?.connectionId;
              if (state === "completed" && typeof made === "string") {
                const connection = await ownedConnection(config, owner.orgId, owner.profileId, made, ctx.abortSignal);
                if (!connection) return { ok: false, status: "not_found", error: "This sign-in did not connect an account for this team." };
                return { ok: true, status: "connected", connection: connectionView(connection) };
              }
              if (["failed", "expired", "cancelled", "canceled", "error"].includes(state)) {
                const problem = record(record(body)?.error);
                return {
                  ok: false, status: state,
                  error: typeof problem?.message === "string" ? problem.message.slice(0, 300) : "The sign-in did not finish.",
                  ...(typeof problem?.isUserFixable === "boolean" && { userFixable: problem.isUserFixable }),
                };
              }
              return { ok: true, status: "pending", sessionId: input.sessionId, hint: "The admin has not finished signing in yet. Check again after they say they are done." };
            }
            if (!input.platform) throw new Error("Pass platform, or sessionId to check a sign-in already started.");
            const query = new URLSearchParams({ profileId: owner.profileId });
            if (input.adAccountIds) query.set("adAccountIds", input.adAccountIds.join(","));
            if (input.force) query.set("force", "true");
            const { body } = await adsRequest(config, { method: "GET", path: `/apis/v1/ads/connect/${input.platform}`, query, orgId: owner.orgId, signal: ctx.abortSignal });
            const result = record(body);
            if (result?.alreadyConnected === true) {
              const connection = parseConnection(result.connection);
              if (connection?.profileId !== owner.profileId) throw new Error(`AIsa Ads returned an unexpected connection. ${CALL_FAILED}`);
              return { ok: true, status: "already_connected", connection: connectionView(connection) };
            }
            if (typeof result?.authUrl !== "string" || !result.authUrl.startsWith("https://") || typeof result.connectSessionId !== "string") {
              throw new Error(`AIsa Ads did not return a sign-in link. ${CALL_FAILED}`);
            }
            return {
              ok: true, status: "sign_in_required", platform: input.platform, platformName: adsPlatformName(input.platform),
              signInUrl: result.authUrl, sessionId: result.connectSessionId,
              ...(typeof result.expiresAt === "string" && { expiresAt: result.expiresAt }),
              hint: "Send this link only to the admin in this direct chat. When they say they finished, call ads_connect with sessionId to confirm.",
            };
          } catch (error) {
            readFailure(error);
          }
        },
      }),
      ads_disconnect: defineTool({
        description: "Disconnect one of the team's ad connections when a team admin explicitly asks to. Always asks the admin to confirm first. " +
          "Campaigns keep running on the ad platform. If an earlier disconnect approval was withdrawn or denied, do not ask again unless the admin does. " +
          "Pass language (the language the person is writing in).",
        inputSchema: disconnectInput,
        approval: {
          async request({ session: current, toolInput, abortSignal, callId }) {
            try {
              const input = parseToolInput(disconnectInput, toolInput);
              const blocked = changeBlocked(current.auth);
              if (blocked) return { type: "denied", reason: blocked };
              const owner = await team(current.auth, abortSignal);
              if (!owner.userId || !callId) return { type: "denied", reason: "Disconnecting an ad account needs a team admin's own chat." };
              if (!await isTeamAdmin(owner)) return { type: "denied", reason: "Only a team admin can disconnect the team's ad accounts." };
              if ((await chatAudience(current.auth)).audience !== "direct") return { type: "denied", reason: DISCONNECT_DIRECT_ONLY };
              const connection = await teamConnection(owner, input.connectionId, abortSignal);
              const locale = await approvalLocale(input.language, current.auth);
              prompts.set(callId, adsDisconnectPrompt(connection.platform, connectionName(connection), locale, current.auth.current?.authenticator));
              await rememberConnectorTarget("ads-disconnect-target", owner.orgId, owner.userId, pinKey(current, callId), connection.id);
              return "user-approval";
            } catch (error) {
              return { type: "denied", reason: (error as Error).message };
            }
          },
          response: approvePinnedTarget("ads-disconnect-target"),
          prompt: ({ input, callId }) => prompts.get(callId) ?? adsDisconnectPrompt("AIsa Ads", input.connectionId, input.language ?? "en", channel),
        },
        async execute(input, ctx) {
          const blocked = changeBlocked(ctx.session.auth);
          if (blocked) throw new Error(blocked);
          if (!ctx.approval) throw new Error("Disconnecting an ad account needs the admin's confirmation.");
          const owner = await team(ctx.session.auth, ctx.abortSignal);
          if (!owner.userId || !await isTeamAdmin(owner)) throw new Error("Only a team admin can disconnect the team's ad accounts.");
          if ((await chatAudience(ctx.session.auth)).audience !== "direct") throw new Error(DISCONNECT_DIRECT_ONLY);
          const connection = await teamConnection(owner, input.connectionId, ctx.abortSignal);
          const pinned = await consumeConnectorTarget("ads-disconnect-target", owner.orgId, owner.userId, pinKey(ctx.session, ctx.callId));
          if (pinned !== "approved:" + connection.id) throw new Error("The approval is missing, was used, or no longer matches this connection. Nothing was disconnected.");
          try {
            await adsRequest(config, { method: "DELETE", path: `/apis/v1/ads/connections/${connection.id}`, change: true, orgId: owner.orgId, signal: ctx.abortSignal });
          } catch (error) {
            if (error instanceof AdsApiError && error.outcome === "unknown") {
              return { ok: false, status: "outcome_unknown", error: `${error.message} ${WRITE_UNKNOWN}` };
            }
            if (error instanceof AdsApiError) throw new Error(`AIsa Ads: ${error.message} (${error.code}). Nothing was disconnected.`);
            throw error;
          }
          return {
            ok: true, status: "disconnected", connection: connectionView(connection),
            note: "Campaigns keep running on the ad platform. Pause them there, or before disconnecting, if they should stop.",
          };
        },
      }),
    } : {}),
  };
}

export default defineDynamic(async (ctx) => {
  if (!adsConfigFromEnv(process.env) || !memberScope(ctx.session.auth)) return null;
  if (!adsAudience(await turnChatAudience(ctx))) return null;
  return adsTools(process.env, ctx.session, { scheduled: Boolean(ctx.session.auth.current?.attributes.scheduledOccurrenceId) });
});
