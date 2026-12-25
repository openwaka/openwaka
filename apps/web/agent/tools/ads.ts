import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import type { Locale } from "../../lib/locale";
import { adsApprovalPrompt, adsDisconnectPrompt, adsPlatformName } from "../lib/ads-approval-copy";
import { adsCallFingerprint, adsCardFacts, adsOperationDetail, prepareAdsCall, searchAdsOperations, type AdsCallInput, type PreparedAdsCall } from "../lib/ads-catalog";
import {
  adsRequest,
  CONNECTION_ID,
  listOrgConnections,
  loadAdsCatalog,
  ownedConnection,
  parseConnection,
  type AdsConnection,
} from "../lib/ads-client";
import { AisaApiError, aisaApiConfigFromEnv, findOrgProfileId, orgProfileId } from "../lib/aisa-api";
import { chatAudience, turnChatAudience } from "../lib/chat-audience";
import { claimReview, reviewedApproval, reviewResponse } from "../lib/reviewed-change";
import { memberLocale } from "../lib/connector-sign-in";
import { externalOutput, SEARCH_INLINE_RESULT_CHARS, summarizeResult, type OutputSession } from "../lib/external-output";
import { connectRefusal, requireTeamAdmin, teamAccountAccess, teamAccountActor } from "../lib/team-account-access";
import { announceAccount, checkSignIn, rememberSignIn, teamAccountsOf } from "../lib/team-account-connect";
import {
  CALL_FAILED,
  isExternalSlackSender,
  memberScope,
  needsUserApproval,
  parseToolInput,
  record,
  requireMember,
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
    .describe("The sessionId of a sign-in this tool started, to check whether the person finished it."),
  adAccountIds: z.array(z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)).min(1).max(50).optional()
    .describe("Limit the connection to these platform ad account IDs."),
  force: z.boolean().optional().describe("Start a new sign-in even when the platform is already connected."),
}).strict();
const disconnectInput = z.object({ connectionId, language }).strict();

const NOT_CONNECTED = "No ad account is connected for this team yet. Any full member of the company can connect their own with ads_connect in a direct chat with Waka.";
const DISCONNECT_ADMIN_ONLY = "Only a team admin can disconnect the team's ad accounts.";
const DISCONNECT_DIRECT_ONLY = "A team admin disconnects ad accounts in a direct chat with Waka (web chat or a direct message), not in a shared channel.";

const ADMIN_ONLY = {
  access: "Only a team admin can change who has access to the team's ad accounts and Pages. Ask a team admin to do it.",
  account: "Only a team admin can create ad accounts or change their settings or billing. Ask a team admin to do it.",
};
const ADMIN_DIRECT_ONLY = {
  access: "A team admin changes who has access to ad accounts and Pages in a direct chat with Waka (web chat or a direct message), not in a shared channel.",
  account: "A team admin creates ad accounts and changes their settings or billing in a direct chat with Waka (web chat or a direct message), not in a shared channel.",
};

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

/** Ad accounts have no External switch like connected accounts and custom MCP servers, so Slack Connect channels get none.
 *  Not offered in Teams yet, where the ad approval cards are untested. */
function adsAudience(auth: MemberAuth, room: Awaited<ReturnType<typeof chatAudience>>) {
  return auth.current?.authenticator !== "waka-teams" && room.teamAllowed && !room.personalAccountsOnly && room.audience !== "external";
}

function readFailure(error: unknown): never {
  if (error instanceof AisaApiError) throw new Error(`AIsa Ads: ${error.message} (${error.code}). ${CALL_FAILED}`);
  throw error;
}

export function adsTools(env: NodeJS.ProcessEnv = process.env, session?: OutputSession, options?: { scheduled?: boolean }) {
  const config = aisaApiConfigFromEnv(env);
  if (!config) return null;
  const output = externalOutput({ session, folder: "ads" });
  async function member(auth: MemberAuth) {
    const scope = await requireMember(auth);
    if (!adsAudience(auth, await chatAudience(auth))) throw new Error("The team's ad accounts are unavailable in this chat.");
    return scope;
  }

  /** The team with its AIsa profile, or null before anyone connects the first ad account. */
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

  /** Checked when the card opens and again when the change runs, as the role or the chat can change in between. */
  async function requireAdmin(call: PreparedAdsCall, auth: MemberAuth) {
    const { adminOnly } = call.operation;
    if (!adminOnly) return;
    await requireTeamAdmin(auth, ADMIN_ONLY[adminOnly]);
    if ((await chatAudience(auth)).audience !== "direct") throw new Error(ADMIN_DIRECT_ONLY[adminOnly]);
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
    if (connection.status === "disconnected") throw new Error("This ad connection is disconnected. A full member of the company can connect it again with ads_connect.");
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
      // The card pins the exact request and connection; only the requester's own answer marks it approved.
      approval: { ...reviewedApproval("ads-execute-target", async (toolInput, { session: current, abortSignal }) => {
        const input = parseToolInput(executeInput, toolInput);
        const { call, change } = await prepare(input, abortSignal);
        if (!change) return null;
        const blocked = changeBlocked(current.auth);
        if (blocked) throw new Error(blocked);
        const owner = await team(current.auth, abortSignal);
        if (!owner.userId) throw new Error("Ad changes need a team member's own chat.");
        await requireAdmin(call, current.auth);
        const connection = await teamConnection(owner, input.connectionId, abortSignal);
        const facts = adsCardFacts(call);
        const [locale, account] = await Promise.all([
          approvalLocale(input.language, current.auth),
          facts.money.length || facts.schedule.length || call.effect === "spend" ? adAccount(call, connection, owner.orgId, abortSignal) : null,
        ]);
        return {
          actor: { organizationId: owner.orgId, userId: owner.userId },
          pin: adsCallFingerprint(call, connection),
          prompt: adsApprovalPrompt({ call, facts, platform: connection.platform, connection: connectionName(connection), account, language: locale }, current.auth.current?.authenticator),
        };
      }), response: reviewResponse("ads-execute-target") },
      async execute(raw, ctx): Promise<ExecuteResult> {
        const input = parseToolInput(executeInput, raw);
        const { call, change } = await prepare(input, ctx.abortSignal);
        if (change) {
          const blocked = changeBlocked(ctx.session.auth);
          if (blocked) throw new Error(blocked);
          if (!ctx.approval) throw new Error("This ad change needs the requesting member's approval.");
        }
        const owner = await team(ctx.session.auth, ctx.abortSignal);
        await requireAdmin(call, ctx.session.auth);
        const connection = await teamConnection(owner, input.connectionId, ctx.abortSignal);
        if (change) {
          if (!owner.userId) throw new Error("Ad changes need a team member's own chat.");
          const requireSamePlan = await claimReview("ads-execute-target", { organizationId: owner.orgId, userId: owner.userId }, ctx)
            .catch(() => { throw new Error("The approval is missing, was used, or no longer matches this change. Nothing was sent. Ask the member to review it again."); });
          try {
            requireSamePlan(adsCallFingerprint(call, connection));
          } catch {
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
          if (!(error instanceof AisaApiError)) throw error;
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
        description: "Connect an ad platform account (Meta, Google, TikTok, LinkedIn, Pinterest, Reddit or Microsoft) for the team. Any full member of the company can connect their own, whatever their job, in a direct chat with Waka; guests cannot. " +
          "Returns a private sign-in link for the person who asked. After they say they finished, call again with the sessionId to confirm the connection. " +
          "The team can use the account at once, and Waka tells the team admins who connected it.",
        inputSchema: connectInput,
        toModelOutput: output,
        async execute(input, ctx) {
          const auth = ctx.session.auth;
          await requireMember(auth);
          const actor = teamAccountActor(auth);
          const refusal = connectRefusal(await teamAccountAccess(actor, "connect"), "ad accounts");
          if (refusal || !actor) return refusal;
          if ((await chatAudience(auth)).audience !== "direct") {
            return { ok: false, status: "direct_chat_required", error: "The sign-in link is private. Ask the person to message Waka directly (web chat or a direct message) to connect the ad account." };
          }
          const owner = await connectingTeam(auth, ctx.abortSignal);
          try {
            if (input.sessionId) {
              const found = await checkSignIn(config, "ads", owner, actor.userId, input.sessionId, ctx.abortSignal);
              if (found.status === "connected") {
                return { ok: true, status: "connected", connection: connectionView(found.account), hint: "Everyone on the team can use it now, and the team admins are told who connected it." };
              }
              if (found.status === "failed") return { ok: false, status: found.state, error: found.error, ...(found.userFixable !== undefined && { userFixable: found.userFixable }) };
              if (found.status === "not_found") return { ok: false, status: "not_found", error: "This sign-in did not connect an account for this team, or someone else started it." };
              if (found.status !== "pending") return connectRefusal(found.status, "ad accounts");
              return { ok: true, status: "pending", sessionId: input.sessionId, hint: "The person has not finished signing in yet. Check again after they say they are done." };
            }
            if (!input.platform) throw new Error("Pass platform, or sessionId to check a sign-in already started.");
            const existing = (await teamAccountsOf(config, "ads", owner, ctx.abortSignal)).map(({ id }) => id);
            const query = new URLSearchParams({ profileId: owner.profileId });
            if (input.adAccountIds) query.set("adAccountIds", input.adAccountIds.join(","));
            if (input.force) query.set("force", "true");
            const { body } = await adsRequest(config, { method: "GET", path: `/apis/v1/ads/connect/${input.platform}`, query, orgId: owner.orgId, signal: ctx.abortSignal });
            const result = record(body);
            if (result?.alreadyConnected === true) {
              const connection = parseConnection(result.connection);
              if (connection?.profileId !== owner.profileId) throw new Error(`AIsa Ads returned an unexpected connection. ${CALL_FAILED}`);
              // Without a sign-in there is nothing to follow, but the account can still be new to the team.
              if (!existing.includes(connection.id)) {
                await announceAccount("ads", actor, connection, false, connection.id, "chat").catch(() => console.warn("[accounts] Could not tell the admins about a connected account"));
              }
              return { ok: true, status: "already_connected", connection: connectionView(connection), hint: "If they meant another account of theirs on this platform, call again with force: true." };
            }
            if (typeof result?.authUrl !== "string" || !result.authUrl.startsWith("https://") || typeof result.connectSessionId !== "string") {
              throw new Error(`AIsa Ads did not return a sign-in link. ${CALL_FAILED}`);
            }
            await rememberSignIn("ads", actor, result.connectSessionId, existing);
            return {
              ok: true, status: "sign_in_required", platform: input.platform, platformName: adsPlatformName(input.platform),
              signInUrl: result.authUrl, sessionId: result.connectSessionId,
              ...(typeof result.expiresAt === "string" && { expiresAt: result.expiresAt }),
              hint: "Send this link only to the person who asked, in this direct chat. When they say they finished, call ads_connect with sessionId to confirm.",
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
        approval: { ...reviewedApproval("ads-disconnect-target", async (toolInput, { session: current, abortSignal }) => {
          const input = parseToolInput(disconnectInput, toolInput);
          const blocked = changeBlocked(current.auth);
          if (blocked) throw new Error(blocked);
          const owner = await team(current.auth, abortSignal);
          if (!owner.userId) throw new Error("Disconnecting an ad account needs a team admin's own chat.");
          await requireTeamAdmin(current.auth, DISCONNECT_ADMIN_ONLY);
          if ((await chatAudience(current.auth)).audience !== "direct") throw new Error(DISCONNECT_DIRECT_ONLY);
          const connection = await teamConnection(owner, input.connectionId, abortSignal);
          const locale = await approvalLocale(input.language, current.auth);
          return {
            actor: { organizationId: owner.orgId, userId: owner.userId },
            pin: connection.id,
            prompt: adsDisconnectPrompt(connection.platform, connectionName(connection), locale, current.auth.current?.authenticator),
          };
        }), response: reviewResponse("ads-disconnect-target") },
        async execute(input, ctx) {
          const blocked = changeBlocked(ctx.session.auth);
          if (blocked) throw new Error(blocked);
          if (!ctx.approval) throw new Error("Disconnecting an ad account needs the admin's confirmation.");
          const owner = await team(ctx.session.auth, ctx.abortSignal);
          if (!owner.userId) throw new Error(DISCONNECT_ADMIN_ONLY);
          await requireTeamAdmin(ctx.session.auth, DISCONNECT_ADMIN_ONLY);
          if ((await chatAudience(ctx.session.auth)).audience !== "direct") throw new Error(DISCONNECT_DIRECT_ONLY);
          const connection = await teamConnection(owner, input.connectionId, ctx.abortSignal);
          const requireSamePlan = await claimReview("ads-disconnect-target", { organizationId: owner.orgId, userId: owner.userId }, ctx)
            .catch(() => { throw new Error("Disconnecting an ad account needs the admin's confirmation."); });
          try {
            requireSamePlan(connection.id);
          } catch {
            throw new Error("The approval is missing, was used, or no longer matches this connection. Nothing was disconnected.");
          }
          try {
            await adsRequest(config, { method: "DELETE", path: `/apis/v1/ads/connections/${connection.id}`, change: true, orgId: owner.orgId, signal: ctx.abortSignal });
          } catch (error) {
            if (error instanceof AisaApiError && error.outcome === "unknown") {
              return { ok: false, status: "outcome_unknown", error: `${error.message} ${WRITE_UNKNOWN}` };
            }
            if (error instanceof AisaApiError) throw new Error(`AIsa Ads: ${error.message} (${error.code}). Nothing was disconnected.`);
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
  if (!aisaApiConfigFromEnv(process.env) || !memberScope(ctx.session.auth)) return null;
  if (!adsAudience(ctx.session.auth, await turnChatAudience(ctx))) return null;
  return adsTools(process.env, ctx.session, { scheduled: Boolean(ctx.session.auth.current?.attributes.scheduledOccurrenceId) });
});
