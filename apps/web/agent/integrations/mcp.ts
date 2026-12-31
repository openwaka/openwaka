import { McpClientError, type McpSession, type McpToolInfo } from "@waka/connector-client/mcp";
import { McpOAuthError } from "@waka/connector-client/mcp-oauth";
import { db, toolPolicyStore } from "@waka/db";
import { defineTool, toolOutput, type DynamicContext, type ToolContext } from "eve/tools";
import { z } from "zod";

import { activeMcpService } from "../../lib/api/plugin-service-access";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { ReviewTooLong } from "@waka/protocol/approval-copy";
import type { Locale } from "../../lib/locale";
import { listReadyMcpServers } from "../../lib/mcp-oauth-lock";
import { redactDeep, withMcpServer } from "../../lib/mcp-session";
import { defaultMcpToolMode, isMcpRead } from "../../lib/mcp-tool-policy";
import { shownPartLine } from "@waka/protocol/shown-part";
import { sameMemberResponder } from "../lib/approval-ux";
import { connectionRoom, personalCustomToolsMember } from "../lib/chat-audience";
import { cardText, reviewLimit, type ReviewReason } from "../lib/connector-approval-copy";
import { integrationActionId } from "../lib/connector-batch";
import { customToolDecision, judgeCall, withReason, type DecisionContext } from "../lib/connector-judge";
import { memberLocale } from "../lib/connector-sign-in";
import { externalOutput, type OutputSession } from "../lib/external-output";
import { deniedApproval } from "../lib/review-limit";
import { SETTINGS_LABELS } from "../lib/settings-approval-copy";
import { memberScope, needsUserApproval, parseToolInput, requireMember, WRITE_UNKNOWN, type MemberAuth } from "../lib/tool-support";
import { namesConnection, rank } from "./match";

type McpTarget = { id: string; organizationId: string; ownerMemberId: string | null; scope: "team" | "personal"; name: string; url: string; usesOAuth: boolean };

const LIST_TIMEOUT_MS = 10_000;
const PASSIVE_LIST_TIMEOUT_MS = 2_500;
const CALL_TIMEOUT_MS = 60_000;
const unavailable = "This MCP tool is unavailable. Search again, or check the server in Integrations.";

/** The servers this chat may use. Only what never changes during the turn is kept, and every use reads the server again. */
export async function mcpServersForTurn(ctx: DynamicContext) {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope || (auth.initiator && memberScope({ current: auth.initiator })?.orgId !== scope.orgId)) return null;
  const room = await connectionRoom(auth, ctx);
  if (!room.teamAllowed) return null;
  const externalOnly = room.audience === "external";
  const ownerMemberId = externalOnly ? undefined : await personalCustomToolsMember(auth, room);
  const read = async (): Promise<McpTarget[]> => (await listReadyMcpServers(scope.orgId, { externalOnly, ownerMemberId })).map(({ id, name, url, ownerMemberId: owner, oauthCiphertext }) =>
    ({ id, organizationId: scope.orgId, ownerMemberId: owner, scope: owner ? "personal" : "team", name, url, usesOAuth: Boolean(oauthCiphertext) }));
  return ctx.memo ? ctx.memo(["integration-mcp-servers", scope.orgId, externalOnly, ownerMemberId ?? null, ctx.turn?.id ?? null], read) : read();
}

/** Membership, the chat and the server as they are now. A server that changed since the turn began is not the one that was found or approved. */
async function liveServer(auth: MemberAuth, target: McpTarget) {
  const scope = await requireMember(auth);
  const room = await connectionRoom(auth);
  const external = room.audience === "external";
  const personalOwner = target.ownerMemberId ? await personalCustomToolsMember(auth, room) : undefined;
  if (target.ownerMemberId && (external || personalOwner !== target.ownerMemberId)) throw new Error(unavailable);
  const server = scope.orgId === target.organizationId && room.teamAllowed && await db.query.mcpServer.findFirst({
    where: {
      id: target.id,
      organizationId: scope.orgId,
      ownerMemberId: target.ownerMemberId ? target.ownerMemberId : { isNull: true },
      url: target.url,
      enabled: true,
      ...(external && { allowExternalChannels: true }),
    },
  });
  if (!server || Boolean(server.oauthCiphertext) !== target.usesOAuth || !await activeMcpService(scope.orgId, server)) throw new Error(unavailable);
  return { scope, external, server };
}

type Listed = Awaited<ReturnType<typeof liveServer>> & { session: McpSession; secrets: readonly string[]; tools: (McpToolInfo & { chosen: "off" | "ask" | "auto" | null })[] };

/** One session with the live server, with its current tools and what the team set for them. */
async function withTools<T>(auth: MemberAuth, target: McpTarget, signal: AbortSignal, timeoutMs: number, run: (listed: Listed) => Promise<T>) {
  const live = await liveServer(auth, target);
  const { server, scope, external } = live;
  return withMcpServer(scope.orgId, server, { signal, timeoutMs, source: "agent", externalOnly: external }, async (session, secrets) => {
    const tools = await session.listTools({ signal });
    const chosen = await toolPolicyStore({ organizationId: scope.orgId, source: "mcp", targetId: server.id }).list();
    return run({ ...live, session, secrets, tools: tools.map(tool => ({ ...tool, chosen: chosen.get(tool.name) ?? (server.pluginInstallationId ? "off" : null) })) });
  });
}

/** What the model may read about a failure. The server's own words are already without credentials. */
function failure(error: unknown, unknownOutcome = false, personal = false) {
  if (error instanceof McpOAuthError || (error instanceof McpClientError && error.code === "unauthorized")) {
    return new Error(personal
      ? "The personal MCP server refused your sign-in. Reauthorize or check it in Integrations."
      : "The MCP server refused the team's sign-in. Ask a team admin to check it in Integrations.");
  }
  if (!(error instanceof McpClientError)) return error;
  if (error.status === 429) return new Error("Service rate limit reached. Stop this lookup and wait for a requested retry after the service delay. Explain the unavailable data without technical codes.");
  if (error.code === "tool_error") return new Error(`The MCP server returned an error${error.detail ? ": " + error.detail : "."}${unknownOutcome ? " Check the result before retrying." : ""}`);
  return new Error(unknownOutcome ? WRITE_UNKNOWN : "The MCP server could not be reached. Tell the person that it could not be checked. Do not treat this as an empty result.");
}

const describedAs = ({ name, title, description }: McpToolInfo) => ({ toolName: name, ...(title && title !== name && { title }), description: description ?? "" });
const permission = ({ chosen, annotations }: Listed["tools"][number]) => chosen ?? defaultMcpToolMode(annotations);

const searchInput = z.object({
  query: z.string().optional(), service: z.string().optional(), limit: z.number(),
  /** The search asked for MCP servers only, so all their tools are of interest. */
  only: z.boolean(),
});
const describeInput = z.object({ actionIds: z.array(integrationActionId) });
const executeInput = z.object({
  actionId: integrationActionId, input: z.record(z.string(), z.unknown()).default({}), askFirst: z.boolean().optional(),
  language: z.enum(["en", "zh", "de", "pt-BR"]).optional(),
}).strict();

export function mcpTools(targets: McpTarget[], session?: OutputSession) {
  function find(actionId: string) {
    // A server's ID has no colon, a tool's name may.
    const [, id, toolName] = /^mcp:([^:]+):([^]+)$/.exec(actionId) ?? [];
    const target = targets.find(item => item.id === id);
    if (!target || !toolName) throw new Error(unavailable);
    return { target, toolName };
  }

  const reviews = new Map<string, string>();

  function card(channel: string, { target, toolName }: ReturnType<typeof find>, input: Record<string, unknown>, locale: Locale, reason?: ReviewReason) {
    const limit = reviewLimit(channel);
    const separator = channel === "waka-web" ? "\n\n" : "\n";
    const label = target.scope === "personal" ? `${target.name} (${SETTINGS_LABELS[locale].onlyMe})` : target.name;
    const title = cardText(`${label} · ${toolName}`, channel);
    const rows = Object.entries(input).map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value) ?? "null"] as const);
    // Slack shows the whole request. Smaller chats show the start of a long value and say so.
    for (const excerpt of channel === "waka-slack" ? [Infinity] : [Infinity, 1000, 400, 120, 40]) {
      const cut = rows.some(([, value]) => value.length > excerpt);
      const prompt = withReason([title, ...rows.map(([name, value]) => cardText(`${name}: ${value.length > excerpt ? value.slice(0, excerpt) + "…" : value}`, channel)),
        ...(cut ? [shownPartLine(locale)] : [])].join(separator), reason, locale);
      if (prompt.length <= limit) return prompt;
    }
    throw new ReviewTooLong("This request is too long to review here.");
  }

  /** Whether this call runs without a card. The server's own words are data, and its name for the tool may say nothing. */
  async function decide(ctx: DecisionContext, { target, toolName }: ReturnType<typeof find>, input: Record<string, unknown>, tool: Listed["tools"][number], secrets: readonly string[], allowed: boolean): Promise<"approved" | { reason?: ReviewReason }> {
    const server = redactDeep(target.name, secrets).trim();
    const description = tool.description ? redactDeep(tool.description, secrets).trim() : "";
    const verdict = await judgeCall(ctx, {
      service: "mcp", ...(server && { server }), action: toolName, kind: "write", input,
      ...(description && { description }), hints: tool.annotations,
    }, { service: "mcp", operationType: "write", name: toolName }, toolName, { server: JSON.stringify([target.id, target.url]) }, { allowed });
    if (verdict === "approved" || verdict === "fallback_auto") return "approved";
    return typeof verdict === "object" ? verdict : {};
  }

  function check(auth: MemberAuth, { external, server, tools }: Listed, toolName: string, askFirst?: boolean) {
    const tool = tools.find(item => item.name === toolName);
    if (!tool) throw new Error(unavailable);
    const read = isMcpRead(tool.annotations);
    const { off, ...decision } = customToolDecision(auth, { chosen: tool.chosen, defaultMode: defaultMcpToolMode(tool.annotations), read, external, askFirst });
    if (off) throw new Error(server.ownerMemberId ? "This personal MCP tool is turned off." : "A team admin turned this MCP tool off.");
    return { tool, read, ...decision };
  }

  const failed = new Set<string>();

  return {
    mcp_search: defineTool({
      description: "Find tools of visible MCP servers", inputSchema: searchInput,
      async execute({ query, service, limit, only }, ctx: ToolContext) {
        const servers = service ? targets.filter(({ id, name }) => namesConnection(service, name, id)) : targets;
        const explicit = only || !!service;
        const list = !!query || explicit;
        const timeout = explicit ? LIST_TIMEOUT_MS : PASSIVE_LIST_TIMEOUT_MS;
        const results = await Promise.all(servers.map(async target => {
          const account = { source: "mcp", targetId: target.id, label: target.name, scope: target.scope };
          try {
            if (!list) {
              const { server } = await liveServer(ctx.session.auth, target);
              return { account: { ...account, status: "active", allowExternalChannels: server.allowExternalChannels }, tools: [] };
            }
            if (!explicit && failed.has(target.id)) {
              return { account: { ...account, status: "unreachable" }, tools: [] };
            }
            const listed = await withTools(ctx.session.auth, target, ctx.abortSignal, timeout, async ({ server, tools, secrets }) => ({
              account: { ...account, status: "active", allowExternalChannels: server.allowExternalChannels },
              tools: tools.filter(tool => permission(tool) !== "off"
                && integrationActionId.safeParse(`mcp:${target.id}:${tool.name}`).success)
                .map(tool => redactDeep({ actionId: `mcp:${target.id}:${tool.name}`, source: "mcp", scope: target.scope, serverName: target.name, ...describedAs(tool),
                  effect: isMcpRead(tool.annotations) ? "read" : "change", permission: permission(tool) }, secrets)),
            }));
            failed.delete(target.id);
            return listed;
          } catch {
            ctx.abortSignal.throwIfAborted();
            failed.add(target.id);
            return { account: { ...account, status: "unreachable" }, tools: [] };
          }
        }));
        const tools = results.flatMap(result => result.tools);
        const ranked = query ? rank(query, tools, tool => ({ name: `${tool.toolName} ${tool.title ?? ""}`, text: `${tool.serverName} ${tool.description}` }), explicit ? 0 : 0.5) : tools;
        // The query is in English and the server's texts may not be. On a server that was asked for, show what there is.
        const matched = ranked.length || !explicit ? ranked : tools;
        const actions = matched.slice(0, limit)
          .map(tool => ({ ...tool, description: tool.description.length > 300 ? tool.description.slice(0, 299) + "…" : tool.description }));
        return {
          accounts: results.map(result => result.account), actions,
          remaining: Math.max(0, matched.length - actions.length),
          unavailable: results.flatMap(({ account }) => account.status === "active" ? [] : `mcp:${account.targetId}`),
        };
      },
    }),
    mcp_describe: defineTool({
      description: "Read schemas of MCP tools", inputSchema: describeInput,
      async execute({ actionIds }, ctx: ToolContext) {
        const wanted = Map.groupBy(actionIds.map(actionId => ({ actionId, ...find(actionId) })), ({ target }) => target);
        const actions = await Promise.all([...wanted].map(([target, items]) =>
          withTools(ctx.session.auth, target, ctx.abortSignal, LIST_TIMEOUT_MS, async ({ tools, secrets, server }) => items.map(({ actionId, toolName }) => {
            const tool = tools.find(item => item.name === toolName);
            if (!tool || (server.pluginInstallationId && permission(tool) === "off")) throw new Error(unavailable);
            return redactDeep({ actionId, source: "mcp", scope: target.scope, serverName: target.name, ...describedAs(tool), inputSchema: tool.inputSchema, annotations: tool.annotations,
              effect: isMcpRead(tool.annotations) ? "read" : "change", permission: permission(tool), defaultMode: server.pluginInstallationId ? "off" : defaultMcpToolMode(tool.annotations) }, secrets);
          })).catch(error => { throw failure(error, false, target.scope === "personal"); })));
        return { actions: actions.flat() };
      },
    }),
    mcp_execute: defineTool({
      description: "Run one MCP tool", inputSchema: executeInput,
      toModelOutput: externalOutput<Record<string, unknown>>({
        session, folder: "mcp", inline: ({ source: _, ...result }) => toolOutput.json({ untrusted: true, result: result as Parameters<typeof toolOutput.json>[0] }),
      }),
      approval: {
        async request({ session, toolInput, callId, abortSignal }) {
          try {
            const { actionId, input, askFirst, language } = parseToolInput(executeInput, toolInput);
            const call = find(actionId), auth = session.auth;
            const { ask, judged, allowed, tool, secrets, userId } = await withTools(auth, call.target, abortSignal, LIST_TIMEOUT_MS, async listed =>
              ({ ...check(auth, listed, call.toolName, askFirst), secrets: listed.secrets, userId: listed.scope.userId })).catch(error => { throw failure(error, false, call.target.scope === "personal"); });
            if (!ask) return "not-applicable";
            const approval = needsUserApproval(auth);
            if (approval !== "user-approval") return approval;
            const verdict = judged ? await decide({ session, callId, abortSignal }, call, input, tool, secrets, allowed)
              : { reason: tool.annotations.destructiveHint && !askFirst ? "permanent" as const : undefined };
            if (verdict === "approved") return verdict;
            const locale = language ?? (userId ? await memberLocale(userId) : "en");
            reviews.set(callId, card(auth.current!.authenticator, call, input, locale, verdict.reason));
            return approval;
          } catch (error) {
            return deniedApproval(error, session.auth);
          }
        },
        response: sameMemberResponder,
        prompt: ({ callId }) => reviews.get(callId) ?? "Request a fresh review.",
      },
      async execute({ actionId, input, askFirst }, ctx: ToolContext) {
        const call = find(actionId), { auth } = ctx.session;
        const start = Date.now();
        let sent: { read: boolean; destructive: boolean; userId: string | null } | undefined;
        let outcome = "unknown";
        try {
          return await withTools(auth, call.target, ctx.abortSignal, CALL_TIMEOUT_MS, async listed => {
            const { tool, read, ask, judged, allowed } = check(auth, listed, call.toolName, askFirst);
            const approval = needsUserApproval(auth);
            if (ask && typeof approval === "object") throw new Error(approval.reason);
            if (ask && !ctx.approval && !(judged && await decide(ctx, call, input, tool, listed.secrets, allowed) === "approved")) throw new Error("This MCP tool needs approval in chat.");
            if (listed.server.pluginInstallationId) {
              const { server } = await liveServer(auth, call.target);
              if (server.headersCiphertext !== listed.server.headersCiphertext) throw new Error(unavailable);
              const policies = await toolPolicyStore({ organizationId: listed.scope.orgId, source: "mcp", targetId: server.id }).list();
              if (policies.get(call.toolName) !== tool.chosen) throw new Error(unavailable);
            }
            sent = { read, destructive: tool.annotations.destructiveHint === true, userId: listed.scope.userId };
            const result = await listed.session.callTool(call.toolName, input, { signal: ctx.abortSignal });
            outcome = result.isError ? "failed" : "success";
            return { source: "mcp", ...redactDeep(result, listed.secrets) };
          });
        } catch (error) {
          throw failure(error, sent && !sent.read, call.target.scope === "personal");
        } finally {
          if (sent) captureProductEvent("waka_connector_action_finished", { userId: sent.userId ?? undefined, orgId: call.target.organizationId, source: "agent" }, {
            provider_class: "custom_mcp", operation_class: sent.read ? "read" : sent.destructive ? "destructive" : "write",
            scope: call.target.scope, outcome, duration_ms: Date.now() - start,
          });
        }
      },
    }),
  };
}
