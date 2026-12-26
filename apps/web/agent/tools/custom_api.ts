import { customApiOverrides, db, readyCustomApis, type CustomApi } from "@waka/db";
import { defineDynamic, defineTool, type ToolContext } from "eve/tools";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { createCustomApi, draftSchema } from "../../lib/api/custom-api-config";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { authBaseURL } from "../../lib/auth/origin";
import { rememberConnectOrigin } from "../../lib/connect-origin";
import { defaultApiMode } from "../../lib/custom-api";
import type { Locale } from "../../lib/locale";
import { sameMemberResponder } from "../lib/approval-ux";
import { chatAudience, connectionRoom, teamAudience } from "../lib/chat-audience";
import type { ReviewReason } from "../lib/connector-approval-copy";
import { autonomousChat, autonomousDecision, withReason, type DecisionContext } from "../lib/connector-judge";
import { memberLocale } from "../lib/connector-sign-in";
import { callSchema, sendApiRequest, targetUrl, type ApiCall } from "../lib/custom-api-request";
import { externalOutput } from "../lib/external-output";
import { memberScope, needsUserApproval, parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";

const unavailable = "This API action is unavailable. Check the integration settings.";
type Target = Pick<CustomApi, "id" | "organizationId" | "name" | "baseUrl" | "docsUrl" | "slug" | "allowedMethods"> & { version: number };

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

async function resolveAction(auth: MemberAuth, target: Target, method: string) {
  const scope = await requireMember(auth);
  const room = await connectionRoom(auth);
  if (scope.orgId !== target.organizationId || !room.teamAllowed || room.personalAccountsOnly) throw new Error(unavailable);
  const external = room.audience === "external";
  const api = await db.query.customApi.findFirst({ where: { id: target.id, organizationId: scope.orgId, enabled: true } });
  if (!api?.credentialsSealed || api.updatedAt.getTime() !== target.version || !api.allowedMethods.includes(method) ||
      (external && !api.allowExternalChannels)) throw new Error(unavailable);
  const chosen = (await customApiOverrides(api.id))[method], mode = chosen ?? defaultApiMode(method);
  if (mode === "off") throw new Error(unavailable);
  const ask = mode === "ask" || (external && defaultApiMode(method) === "ask");
  // An admin who set Ask means it, and nothing tells whether an API can restore what it deletes.
  return { api, scope, ask, mayDecide: ask && !chosen && !external && method !== "DELETE" };
}

/** Whether Autonomous sends this request without a card. The path and the input are all that says what it does. */
async function decide(ctx: DecisionContext, { id, name, baseUrl, version }: Target, method: string, { path, query, body }: ApiCall): Promise<"approved" | { reason?: ReviewReason }> {
  if (!await autonomousChat(ctx.session.auth)) return {};
  const action = `${method} ${path}`;
  const verdict = await autonomousDecision(ctx, {
    service: "custom_api", action, kind: "write", input: { ...(query && { query }), ...(body && { body: JSON.parse(body) }) },
    description: `${method} request to ${name}, a REST API that the team connected at ${baseUrl}. Nothing describes this request but its path and input. `
      + "When they do not show what it does, it is not known to be what the person asked for.",
  }, { service: "custom_api", operationType: "write", name: path }, action, { server: JSON.stringify([id, version]) });
  // The decision can take seconds. Someone may have changed the mode meanwhile.
  if (verdict === "approved" && await autonomousChat(ctx.session.auth)) return "approved";
  return typeof verdict === "object" ? verdict : {};
}

export function apiTool(target: Target, method: string, session: Pick<ToolContext["session"], "auth">, fetchImpl?: typeof fetch) {
  const reasons = new Map<string, { reason?: ReviewReason; locale: Locale }>();
  return defineTool({
    description: `${method} requests to ${target.name} under ${target.baseUrl}.${target.docsUrl ? " Documentation: " + target.docsUrl : ""} Never supply credentials.`,
    inputSchema: callSchema,
    toModelOutput: externalOutput<Awaited<ReturnType<typeof sendApiRequest>>>({
      folder: "connectors", session, metadata: output => ({ status: output.status }),
    }),
    approval: {
      async request({ session, toolInput, callId, abortSignal }) {
        try {
          const input = parseToolInput(callSchema, toolInput);
          targetUrl(target.baseUrl, input.path);
          const { ask, mayDecide, scope } = await resolveAction(session.auth, target, method);
          if (!ask) return "not-applicable";
          const approval = needsUserApproval(session.auth);
          if (!mayDecide || approval !== "user-approval") return approval;
          const check = await decide({ session, callId, abortSignal }, target, method, input);
          if (check === "approved") return check;
          if (check.reason && scope.userId) reasons.set(callId, { reason: check.reason, locale: await memberLocale(scope.userId) });
          return approval;
        } catch {
          return { type: "denied", reason: unavailable };
        }
      },
      response: sameMemberResponder,
      prompt({ input, callId }) {
        const url = targetUrl(target.baseUrl, input.path);
        for (const [key, value] of Object.entries(input.query ?? {})) url.searchParams.set(key, value);
        const why = reasons.get(callId);
        return withReason([target.name, method + " " + url.href, input.body].filter(Boolean).join("\n"), why?.reason, why?.locale ?? "en");
      },
    },
    async execute(input, ctx) {
      const call = parseToolInput(callSchema, input);
      const { api, scope, ask, mayDecide } = await resolveAction(ctx.session.auth, target, method);
      const approval = needsUserApproval(ctx.session.auth);
      if (ask && typeof approval === "object") throw new Error(approval.reason);
      if (ask && !ctx.approval && !(mayDecide && await decide(ctx, target, method, call) === "approved")) throw new Error("This API action needs approval in chat.");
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
  });
}

export default defineDynamic(async ctx => {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope || (auth.initiator && memberScope({ current: auth.initiator })?.orgId !== scope.orgId)) return null;
  const room = await connectionRoom(auth, ctx);
  if (!room.teamAllowed) return null;
  const internal = teamAudience(room.audience);
  // Memoize only public metadata. Re-read membership, destination, credentials and policy immediately before dispatch.
  const targets = await ctx.memo(["custom-apis", scope.orgId, scope.memberId, ctx.turn?.id ?? null], async () => {
    await requireMember(auth);
    const rows = room.personalAccountsOnly ? [] : await readyCustomApis(scope.orgId, !internal);
    return rows.map(({ updatedAt, ...row }) => ({ ...row, version: updatedAt.getTime() }));
  });
  const actions = targets.flatMap(target => target.allowedMethods.map(method =>
    [`api_${target.slug}_${method.toLowerCase()}`, apiTool(target, method, ctx.session)] as const));
  // Everyone gets the setup tool and only admins can run it. In a shared room, a tool list that depends on the speaker's role breaks the prompt cache.
  const interactive = internal && scope.userId && scope.memberId && !auth.current?.attributes.scheduledOccurrenceId;
  return { ...(interactive && { create_custom_api: setup }), ...Object.fromEntries(actions) };
});
