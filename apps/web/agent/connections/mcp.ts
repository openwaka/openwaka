import { listReadyMcpServers, lockMcpOAuth } from "../../lib/mcp-oauth-lock";
import { connectionRoom, requireConnectionAudience } from "../lib/chat-audience";
import { mcpAllowPrivateNetwork, mcpFetch, mcpSecretValues, redactMcpSecrets } from "@waka/connector-client/mcp";
import { freshMcpAccessToken } from "@waka/connector-client/mcp-oauth";
import { openMcpHeaders, db } from "@waka/db";
import { defineDynamic, defineMcpClientConnection } from "eve/connections";
import { toolOutput } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";

import { externalOutput } from "../lib/external-output";
import { readApprovalMode } from "../../lib/api/team-settings";
import { cardText, reasonCopy } from "../lib/connector-approval-copy";
import { autonomousDecision } from "../lib/connector-judge";
import { memberLocale } from "../lib/connector-sign-in";
import { isGoalWake } from "../lib/goal-auth";
import { commentRun, memberScope, needsUserApproval, requireMember } from "../lib/tool-support";

const guardHeader = "x-waka-mcp-origin";
type JsonValue = Parameters<typeof toolOutput.json>[0];

// Eve 1.6 uses global fetch for MCP and has no per-connection fetch option.
// Route only marked requests through the console's DNS-checked, size-limited transport.
function installMcpFetch() {
  const fetch = globalThis.fetch;
  const guarded = mcpFetch({ timeoutMs: 60_000, allowPrivateNetwork: mcpAllowPrivateNetwork() });
  globalThis.fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const guard = headers.get(guardHeader);
    if (guard === null) return fetch(input, init);
    const [origin, ...headerNames] = guard.split(" ");
    headers.delete(guardHeader);
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.origin !== origin) throw new Error("MCP requests must stay on the configured server origin.");
    const response = await guarded(input, { ...init, headers, redirect: "error" });
    const credentialHeaders = Object.fromEntries(headerNames.map((name) => [name, headers.get(name) ?? ""]));
    return redactResponse(response, mcpSecretValues(credentialHeaders));
  };
}

let fetchInstalled = false;

function redact(value: JsonValue, secrets: readonly string[]): JsonValue {
  if (typeof value === "string") return redactMcpSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [redactMcpSecrets(key, secrets), redact(item, secrets)]));
  }
  return value;
}

// Eve surfaces protocol and tool errors before toModelOutput. Redact at the transport
// boundary so echoed credentials are removed from errors, tool metadata, and results.
export async function redactResponse(response: Response, secrets: readonly string[]): Promise<Response> {
  // Eve exposes transport errors directly to the model. Keep the status and retry policy,
  // but give the tool a safe explanation even when the service supplied an empty body.
  if (response.status === 429) {
    await response.body?.cancel().catch(() => undefined);
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.set("content-type", "text/plain");
    const retryAfter = headers.get("retry-after")?.trim();
    const delayHint = retryAfter && /^\d+$/.test(retryAfter)
      ? ` Wait at least ${retryAfter} seconds before retrying.`
      : retryAfter && !Number.isNaN(Date.parse(retryAfter))
        ? ` Wait until ${new Date(retryAfter).toUTCString()} before retrying.`
        : "";
    return new Response(`Service rate limit reached.${delayHint} Stop this lookup and wait for a requested retry after the service delay. Explain the unavailable data without technical codes.`, {
      status: response.status, headers,
    });
  }
  if (!response.body || !secrets.length) return response;

  const redactJson = (text: string) => {
    try {
      return JSON.stringify(redact(JSON.parse(text), secrets));
    } catch {
      return redactMcpSecrets(text, secrets);
    }
  };
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const init = { status: response.status, statusText: response.statusText, headers };
  if (!headers.get("content-type")?.startsWith("text/event-stream")) {
    return new Response(redactJson(await response.text()), init);
  }

  // Streamable HTTP can carry each JSON-RPC envelope as an SSE event.
  let pending = "";
  let afterCR = false;
  const body = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, string>({
    transform(chunk, controller) {
      // CR ends a line immediately. A following LF belongs to that same break, even in the next chunk.
      if (afterCR && chunk.startsWith("\n")) chunk = chunk.slice(1);
      afterCR = chunk.endsWith("\r");
      pending += chunk.replace(/\r\n?/g, "\n");
      const events = pending.split("\n\n");
      pending = events.pop()!;
      for (const event of events) {
        const lines = event.split("\n");
        const data = lines.filter(line => line === "data" || line.startsWith("data:"));
        const fields = lines.filter(line => line !== "data" && !line.startsWith("data:"))
          .map(line => redactMcpSecrets(line, secrets));
        if (data.length) fields.push("data: " + redactJson(data.map(line => line.slice(5).replace(/^ /, "")).join("\n")));
        controller.enqueue(fields.join("\n") + "\n\n");
      }
    },
  })).pipeThrough(new TextEncoderStream());
  return new Response(body, init);
}

type McpContext = Parameters<Parameters<typeof defineDynamic>[0]>[0];

export async function teamMcpConnections(ctx: McpContext) {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope || (auth.initiator && memberScope({ current: auth.initiator })?.orgId !== scope.orgId)) return null;

  const room = await connectionRoom(auth, ctx);
  if (!room.teamAllowed) return null;
  const externalOnly = room.audience === "external";
  const servers = await ctx.memo([scope.orgId, scope.memberId, externalOnly, ctx.turn?.id ?? null], async () => {
    await requireMember(auth);
    return (await listReadyMcpServers(scope.orgId, { externalOnly })).map(({ id, name, url, oauthCiphertext }) => ({
      id, name, url, usesOAuth: Boolean(oauthCiphertext),
    }));
  });
  if (!servers.length) return null;

  if (!fetchInstalled) {
    installMcpFetch();
    fetchInstalled = true;
  }
  const attrs = auth.current?.attributes;
  const autonomous = !externalOnly && scope.userId && needsUserApproval(auth) === "user-approval" && !commentRun(auth) &&
    !attrs?.webParticipant && !attrs?.eventRunId && (!attrs?.scheduledSegmentId || isGoalWake(auth.current)) &&
    await readApprovalMode(scope.orgId) === "autonomous";
  return Object.fromEntries(servers.map(({ id, name, url, usesOAuth }) => {
    let accessToken: string | undefined;
    let rejected: string | undefined;
    const standard: ApprovalPolicy = ({ session, toolAnnotations }) =>
      toolAnnotations?.readOnlyHint === true && toolAnnotations.destructiveHint !== true
        ? "not-applicable" : needsUserApproval(session.auth);
    const prompts = new Map<string, string>();
    const request: ApprovalPolicy = async context => {
      const { session, toolName, toolInput, toolAnnotations, callId } = context;
      const baseline = await standard(context);
      if (await readApprovalMode(scope.orgId) !== "autonomous") return baseline;
      if (toolInput?.askFirst === true) return needsUserApproval(session.auth);
      if (baseline !== "user-approval" || !toolInput || !toolName) return baseline;
      const action = toolName.replace(`team-mcp-${id}__`, "");
      const { readOnlyHint, destructiveHint, idempotentHint, openWorldHint } = toolAnnotations ?? {};
      const hints = { readOnlyHint, destructiveHint, idempotentHint, openWorldHint };
      const verdict = await autonomousDecision(context, { service: "mcp", action, kind: "write", input: toolInput, hints },
        { service: "mcp", operationType: "write", name: action }, action, { server: JSON.stringify([id, url]) });
      // Eve passes this clearance straight to execution. Recheck the live mode after waiting for the decision.
      if (verdict === "approved" && await readApprovalMode(scope.orgId) === "autonomous") return "approved";
      const locale = await memberLocale(scope.userId!);
      const title = cardText(name + " · " + action, session.auth.current!.authenticator);
      const reason = typeof verdict === "object" && reasonCopy[verdict.reason][locale];
      prompts.set(callId, [title, reason].filter(Boolean).join("\n"));
      return baseline;
    };
    return [
      `team-mcp-${id}`,
      defineMcpClientConnection({
        url,
        description: `Team MCP server: ${name}`,
        instanceKey: id,
        protocolVersionDiscovery: false,
        auth: usesOAuth ? {
          evict() { rejected = accessToken; },
          async getToken() {
            const audience = await requireConnectionAudience(auth);
            accessToken = await freshMcpAccessToken({
              rejected,
              options: { allowPrivateNetwork: mcpAllowPrivateNetwork() },
              lock: (refresh) => lockMcpOAuth(scope.orgId, id, refresh, "agent", { url, externalOnly: audience === "external" }),
            });
            rejected = undefined;
            return { token: accessToken };
          },
        } : undefined,
        async headers({ session }) {
          const audience = await requireConnectionAudience(session.auth);
          const member = await requireMember(session.auth);
          if (member.orgId !== scope.orgId) throw new Error("The MCP server is unavailable.");
          const server = await db.query.mcpServer
            .findFirst({
              where: {
                id,
                organizationId: scope.orgId,
                url,
                enabled: true,
                ...(audience === "external" ? { allowExternalChannels: true } : {}),
              },
              columns: { headersCiphertext: true, oauthCiphertext: true },
            })
            .then((row) => row ?? null);
          if (!server || Boolean(server.oauthCiphertext) !== usesOAuth) throw new Error("The MCP server is unavailable.");
          const headers = openMcpHeaders(server.headersCiphertext);
          const headerNames = usesOAuth ? ["authorization"] : Object.keys(headers);
          return { ...headers, [guardHeader]: [new URL(url).origin, ...headerNames].join(" ") };
        },
        approval: autonomous ? { request, prompt: ({ callId }) => prompts.get(callId) ?? name } : standard,
        toolCall: {
          toModelOutput: externalOutput({
            session: ctx.session, folder: "mcp",
            inline: (output) => toolOutput.json({
              untrusted: true,
              result: (output ?? null) as JsonValue,
            }),
          }),
        },
      }),
    ] as const;
  }));
}

export default defineDynamic(teamMcpConnections);
