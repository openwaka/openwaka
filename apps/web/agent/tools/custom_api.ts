import { customApiOverrides, db, readyCustomApis, type CustomApi } from "@waka/db";
import { defineDynamic, defineTool, type DynamicContext, type ToolContext } from "eve/tools";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { createCustomApi, draftSchema } from "../../lib/api/custom-api-config";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { authBaseURL } from "../../lib/auth/origin";
import { rememberConnectOrigin } from "../../lib/connect-origin";
import { defaultApiMode } from "../../lib/custom-api";
import type { Locale } from "../../lib/locale";
import { unifiedTurn } from "../integrations/flag";
import { sameMemberResponder } from "../lib/approval-ux";
import { chatAudience, connectionRoom, teamAudience } from "../lib/chat-audience";
import type { ReviewReason } from "../lib/connector-approval-copy";
import { customToolDecision, judgeCall, withReason, type DecisionContext } from "../lib/connector-judge";
import { memberLocale } from "../lib/connector-sign-in";
import { callSchema, sendApiRequest, targetUrl, type ApiCall } from "../lib/custom-api-request";
import { externalOutput } from "../lib/external-output";
import { memberScope, needsUserApproval, parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";

const unavailable = "This API action is unavailable. Check the integration settings.";
export type ApiTarget = Pick<CustomApi, "id" | "organizationId" | "name" | "baseUrl" | "docsUrl" | "slug" | "allowedMethods"> & { version: number };

async function setupAdmin(auth: MemberAuth) {
  const scope = memberScope(auth);
  if (!scope?.userId || !scope.memberId || auth.current?.attributes.scheduledOccurrenceId) return null;
  const member = await db.query.member.findFirst({
    where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId }, columns: { role: true },
  });
  return isOrgAdminRole(member?.role) ? { userId: scope.userId, organizationId: scope.orgId } : null;
}

const setup = defineTool({
  availableInSubagents: false,
  description: "Only team admins can use this. When one asks to connect a REST API, create a draft and give them the returned 24-hour setup link. Never ask for, accept or include credentials. Use only public HTTPS URLs without credentials or queries. For api_key_header supply authMeta.headerName, api_key_query queryParam, hmac hmacHeader and hmacAlgorithm (hex signature of raw body).",
  inputSchema: draftSchema,
  async execute(input, ctx) {
    const auth = ctx.session.auth;
    await requireMember(auth);
    const room = await chatAudience(auth);
    const actor = await setupAdmin(auth);
    if (!actor || !room.teamAllowed || !teamAudience(room.audience)) throw new Error("Only admins in internal interactive chats can add APIs.");
    const result = await createCustomApi(actor, parseToolInput(draftSchema, input), "chat");
    if ("error" in result) return { error: result.error };
    // No turn waits a day for the page, so this chat goes on by itself once the credentials are saved.
    await rememberConnectOrigin(result.token!, ctx.session, { name: result.api.name, then: "continue", locale: await memberLocale(actor.userId) }, new Date(Date.now() + 86_400_000));
    return { name: result.api.name, url: new URL("/connect-api/" + result.token, authBaseURL()).href, expiresInHours: 24,
      note: "You go on in this chat by yourself once the credentials are saved. Do not ask them to come back and say so." };
  },
});

async function resolveAction(auth: MemberAuth, target: ApiTarget, method: string, askFirst?: boolean) {
  const scope = await requireMember(auth);
  const room = await connectionRoom(auth);
  if (scope.orgId !== target.organizationId || !room.teamAllowed || room.personalAccountsOnly) throw new Error(unavailable);
  const external = room.audience === "external";
  const api = await db.query.customApi.findFirst({ where: { id: target.id, organizationId: scope.orgId, enabled: true } });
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
        return withReason([target.name, method + " " + url.href, call.body].filter(Boolean).join("\n"), why?.reason, why?.locale ?? "en");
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
          scope: "team", outcome, duration_ms: Date.now() - start,
        });
      }
    },
  };
}

export function apiTool(target: ApiTarget, method: string, session: Pick<ToolContext["session"], "auth">, fetchImpl?: typeof fetch) {
  return defineTool({
    description: `${method} requests to ${target.name} under ${target.baseUrl}.${target.docsUrl ? " Documentation: " + target.docsUrl : ""} Never supply credentials.`,
    inputSchema: callSchema,
    ...apiRequests(input => ({ target, method, call: parseToolInput(callSchema, input) }), { session, fetchImpl }),
  });
}

/** The APIs of this chat and, where people talk to Waka, the tool that sets one up. */
export async function customApisForTurn(ctx: DynamicContext, unified = false) {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope || (auth.initiator && memberScope({ current: auth.initiator })?.orgId !== scope.orgId)) return null;
  const room = await connectionRoom(auth, ctx);
  if (!room.teamAllowed) return null;
  const internal = teamAudience(room.audience);
  // Memoize only public metadata. Re-read membership, destination, credentials and policy immediately before dispatch.
  const read = async (): Promise<ApiTarget[]> => {
    // Unified tools are registered for the chat and check the speaker themselves.
    if (!unified) await requireMember(auth);
    const rows = room.personalAccountsOnly ? [] : await readyCustomApis(scope.orgId, !internal);
    return rows.map(({ updatedAt, ...row }) => ({ ...row, version: updatedAt.getTime() }));
  };
  const targets = ctx.memo ? await ctx.memo(["custom-apis", scope.orgId, scope.memberId, ctx.turn?.id ?? null], read) : await read();
  // Everyone gets the setup tool and only admins can run it. In a shared room, a tool list that depends on the speaker's role breaks the prompt cache.
  const interactive = internal && scope.userId && scope.memberId && !auth.current?.attributes.scheduledOccurrenceId;
  return { targets, internal, setup: interactive ? setup : null };
}

export default defineDynamic(async ctx => {
  if (await unifiedTurn(ctx)) return null;
  const apis = await customApisForTurn(ctx);
  return apis && { ...(apis.setup && { create_custom_api: setup }), ...Object.fromEntries(apis.targets.flatMap(target => target.allowedMethods.map(method =>
    [`api_${target.slug}_${method.toLowerCase()}`, apiTool(target, method, ctx.session)] as const))) };
});
