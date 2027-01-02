import { customApiOverrides, db, ownApis, readyCustomApis, type CustomApi } from "@waka/db";
import { defineTool, type DynamicContext, type ToolContext } from "eve/tools";
import { z } from "zod";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { createCustomApi, draftSchema } from "../../lib/api/custom-api-config";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { authBaseURL } from "../../lib/auth/origin";
import { rememberConnectOrigin } from "../../lib/connect-origin";
import { defaultApiMode } from "../../lib/custom-api";
import type { Locale } from "../../lib/locale";
import { sameMemberResponder } from "../lib/approval-ux";
import { chatAudience, connectionRoom, personalCustomToolsMember, teamAudience } from "../lib/chat-audience";
import type { ReviewReason } from "../lib/connector-approval-copy";
import { customToolDecision, judgeCall, withReason, type DecisionContext } from "../lib/connector-judge";
import { memberLocale } from "../lib/connector-sign-in";
import { sendApiRequest, targetUrl, type ApiCall } from "../lib/custom-api-request";
import { externalOutput } from "../lib/external-output";
import { SETTINGS_LABELS } from "../lib/settings-approval-copy";
import { memberScope, needsUserApproval, parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";

const unavailable = "This API action is unavailable. Check the integration settings.";
export type ApiTarget = Pick<CustomApi, "id" | "organizationId" | "ownerMemberId" | "name" | "baseUrl" | "docsUrl" | "slug" | "allowedMethods"> & {
  scope?: "team" | "personal";
  version: number;
};

const setupSchema = draftSchema.extend({ scope: z.enum(["team", "personal"]).optional() }).strict();

async function setupActor(auth: MemberAuth) {
  const scope = memberScope(auth);
  if (!scope?.userId || !scope.memberId || auth.current?.attributes.scheduledOccurrenceId) return null;
  const member = await db.query.member.findFirst({
    where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId }, columns: { id: true, role: true },
  });
  return member ? { userId: scope.userId, organizationId: scope.orgId, memberId: member.id, role: member.role, isAdmin: isOrgAdminRole(member.role) } : null;
}

const setup = defineTool({
  availableInSubagents: false,
  description: "Connect a REST API by creating a draft and giving the person the returned 24-hour setup link. Team admins can add team APIs in internal chats (scope team, default for admins) or personal APIs in direct chats (scope personal). Regular members can add personal APIs in direct chats (scope personal) when allowed by team settings. Never ask for, accept or include credentials. Use only public HTTPS URLs without credentials or queries. For api_key_header supply authMeta.headerName, api_key_query queryParam, hmac hmacHeader and hmacAlgorithm (hex signature of raw body).",
  inputSchema: setupSchema,
  async execute(input, ctx) {
    const auth = ctx.session.auth;
    await requireMember(auth);
    const room = await chatAudience(auth);
    const actor = await setupActor(auth);
    if (!actor || !room.teamAllowed || !teamAudience(room.audience)) throw new Error("Only verified members in internal interactive chats can add APIs.");
    const parsed = parseToolInput(setupSchema, input);
    const targetScope: "team" | "personal" = parsed.scope ?? (actor.isAdmin ? "team" : "personal");
    if (targetScope === "team" && !actor.isAdmin) {
      throw new Error("Only admins can add team APIs. Ask an admin, or add a personal API in a direct chat with Setall.");
    }
    if (targetScope === "personal") {
      if (room.audience !== "direct") throw new Error("Personal REST APIs can only be added in a direct chat with Setall.");
      if (!await personalCustomToolsMember(auth, room)) throw new Error("Personal custom integrations are turned off by a team admin.");
    }
    const result = await createCustomApi(actor, { ...parsed, scope: targetScope }, "chat");
    if ("error" in result) return { error: result.error };
    // No turn waits a day for the page, so this chat goes on by itself once the credentials are saved.
    await rememberConnectOrigin(result.token!, ctx.session, { name: result.api.name, then: "continue", locale: await memberLocale(actor.userId) }, new Date(Date.now() + 86_400_000));
    return { name: result.api.name, scope: targetScope, url: new URL("/connect-api/" + result.token, authBaseURL()).href, expiresInHours: 24,
      note: "You go on in this chat by yourself once the credentials are saved. Do not ask them to come back and say so." };
  },
});

async function resolveAction(auth: MemberAuth, target: ApiTarget, method: string, askFirst?: boolean) {
  const scope = await requireMember(auth);
  const room = await connectionRoom(auth);
  if (scope.orgId !== target.organizationId || !room.teamAllowed || room.personalAccountsOnly) throw new Error(unavailable);
  const external = room.audience === "external";
  const personalOwner = target.ownerMemberId ? await personalCustomToolsMember(auth, room) : undefined;
  if (target.ownerMemberId && (external || personalOwner !== target.ownerMemberId)) throw new Error(unavailable);
  const api = await db.query.customApi.findFirst({
    where: {
      ...ownApis,
      id: target.id,
      organizationId: scope.orgId,
      ownerMemberId: target.ownerMemberId ? target.ownerMemberId : { isNull: true },
      enabled: true,
    },
  });
  if (!api?.credentialsSealed || api.updatedAt.getTime() !== target.version || !api.allowedMethods.includes(method) ||
      (external && !api.allowExternalChannels)) throw new Error(unavailable);
  const chosen = (await customApiOverrides(api.id))[method];
  const { off, ...decision } = customToolDecision(auth, { chosen, defaultMode: defaultApiMode(method), read: method === "GET", external, askFirst });
  if (off) throw new Error(unavailable);
  return { api, scope, ...decision };
}

/** Whether this request runs without a card. The path and the input are all that says what it does. */
async function decide(ctx: DecisionContext, { id, name, baseUrl, version }: ApiTarget, method: string, { path, query, body }: ApiCall, allowed: boolean): Promise<"approved" | { reason?: ReviewReason }> {
  const verdict = await judgeCall(ctx, {
    service: "custom_api", action: `${method} ${path}`, kind: "write", input: { ...(query && { query }), ...(body && { body: JSON.parse(body) }) },
    description: `${method} request to ${name}, a REST API that the team connected at ${baseUrl}. Nothing describes this request but its path and input. `
      + "When they do not show what it does, it is not known to be what the person asked for.",
  }, { service: "custom_api", operationType: "write", name: path }, path, { server: JSON.stringify([id, version]) }, { allowed });
  if (verdict === "approved" || verdict === "fallback_auto") return "approved";
  return typeof verdict === "object" ? verdict : {};
}

type ApiRequest = { target: ApiTarget; method: string; call: ApiCall; askFirst?: boolean; language?: Locale };
type RequestOptions = { session?: Pick<ToolContext["session"], "auth">; fetchImpl?: typeof fetch };

/** Approve and send one request. `read` finds the API, the method and the request in the tool's input. */
export function apiRequests(read: (input: unknown) => ApiRequest, { session, fetchImpl }: RequestOptions) {
  const reasons = new Map<string, { reason?: ReviewReason; locale: Locale }>();
  return {
    toModelOutput: externalOutput<Awaited<ReturnType<typeof sendApiRequest>>>({
      folder: "connectors", session, metadata: output => ({ status: output.status }),
    }),
    approval: {
      async request({ session, toolInput, callId, abortSignal }: DecisionContext & { toolInput?: unknown }) {
        try {
          const { target, method, call, askFirst, language } = read(toolInput);
          targetUrl(target.baseUrl, call.path);
          const { ask, judged, allowed, scope } = await resolveAction(session.auth, target, method, askFirst);
          if (!ask) return "not-applicable" as const;
          const approval = needsUserApproval(session.auth);
          if (!judged || approval !== "user-approval") return approval;
          const check = await decide({ session, callId, abortSignal }, target, method, call, allowed);
          if (check === "approved") return check;
          if (check.reason && scope.userId) reasons.set(callId, { reason: check.reason, locale: language ?? await memberLocale(scope.userId) });
          return approval;
        } catch {
          return { type: "denied" as const, reason: unavailable };
        }
      },
      response: sameMemberResponder,
      prompt({ input, callId }: { input: unknown; callId: string }) {
        const { target, method, call } = read(input);
        const url = targetUrl(target.baseUrl, call.path);
        for (const [key, value] of Object.entries(call.query ?? {})) url.searchParams.set(key, value);
        const why = reasons.get(callId);
        const locale = why?.locale ?? "en";
        const targetScope = target.scope ?? (target.ownerMemberId ? "personal" : "team");
        const label = targetScope === "personal" ? `${target.name} (${SETTINGS_LABELS[locale].onlyMe})` : target.name;
        return withReason([label, method + " " + url.href, call.body].filter(Boolean).join("\n"), why?.reason, locale);
      },
    },
    async execute(input: unknown, ctx: ToolContext) {
      const { target, method, call, askFirst } = read(input);
      const { api, scope, ask, judged, allowed } = await resolveAction(ctx.session.auth, target, method, askFirst);
      const approval = needsUserApproval(ctx.session.auth);
      if (ask && typeof approval === "object") throw new Error(approval.reason);
      if (ask && !ctx.approval && !(judged && await decide(ctx, target, method, call, allowed) === "approved")) throw new Error("This API action needs approval in chat.");
      const start = Date.now();
      let outcome = "unknown";
      try {
        const result = await sendApiRequest(api, method, call, ctx.abortSignal, fetchImpl);
        outcome = result.ok ? "success" : "failed";
        return result;
      } finally {
        captureProductEvent("waka_connector_action_finished", { userId: scope.userId, orgId: scope.orgId, source: "agent" }, {
          provider_class: "custom_api", operation_class: method === "GET" ? "read" : method === "DELETE" ? "destructive" : "write",
          scope: target.scope ?? (target.ownerMemberId ? "personal" : "team"), outcome, duration_ms: Date.now() - start,
        });
      }
    },
  };
}

/** The APIs of this chat and, where people talk to Waka, the tool that sets one up. */
export async function customApisForTurn(ctx: DynamicContext) {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope || (auth.initiator && memberScope({ current: auth.initiator })?.orgId !== scope.orgId)) return null;
  const room = await connectionRoom(auth, ctx);
  if (!room.teamAllowed) return null;
  const internal = teamAudience(room.audience);
  const ownerMemberId = internal ? await personalCustomToolsMember(auth, room) : undefined;
  // Memoize only public metadata. Re-read membership, destination, credentials and policy immediately before dispatch.
  const read = async (): Promise<ApiTarget[]> => {
    // The tools are registered for the chat and check the speaker themselves.
    const rows = room.personalAccountsOnly ? [] : await readyCustomApis(scope.orgId, !internal, ownerMemberId ? { ownerMemberId } : undefined);
    return rows.map(({ updatedAt, ...row }) => ({ ...row, scope: row.ownerMemberId ? "personal" : "team", version: updatedAt.getTime() }));
  };
  const targets = ctx.memo ? await ctx.memo(["custom-apis", scope.orgId, scope.memberId, ownerMemberId ?? null, ctx.turn?.id ?? null], read) : await read();
  // Everyone gets the setup tool and it checks role/scope at execution. In a shared room, a tool list that depends on the speaker's role breaks the prompt cache.
  const interactive = internal && scope.userId && scope.memberId && !auth.current?.attributes.scheduledOccurrenceId;
  return { targets, internal, setup: interactive ? setup : null };
}
