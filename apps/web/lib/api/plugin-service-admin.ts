import { McpOAuthError } from "@waka/connector-client/mcp-oauth";
import { db, pluginToolReviewPrefix, sealMcpHeaders, sealMcpOAuth, stopServiceDocData, tables, toolPolicyStore, TOOL_POLICY_MODES, type ToolPolicyUpdate } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";

import { integrationActionId } from "../../agent/lib/connector-batch";
import { captureProductEvent } from "../analytics/product-server";
import { captureConversion } from "../analytics/server";
import { pluginToolImpact } from "../mcp-tool-policy";
import { mcpReady } from "../mcp-oauth-lock";
import { redactDeep, withMcpServer } from "../mcp-session";
import { externalChannelsOffered } from "../teams-config";
import { policyMetric } from "./connector-tools";
import { preparePluginConsent } from "./mcp-oauth";
import { authHeaders } from "./mcp-servers";
import { json, type OrgActor } from "./org-context";
import { activeMcpService } from "./plugin-service-access";

const key = z.string().trim().min(1).max(4096);
const version = z.number().int().nonnegative();
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("oauth"), version, registration: z.object({ clientId: key, clientSecret: key }).strict().optional() }).strict(),
  z.object({ action: z.literal("key"), version, value: key, header: z.string().trim().min(1).max(100).optional() }).strict(),
  z.object({ action: z.literal("review") }).strict(),
  z.object({ action: z.literal("disable"), version }).strict(),
  z.object({ action: z.literal("allow"), review: z.string().length(64), external: z.boolean(),
    choices: z.array(z.object({ actionId: integrationActionId, mode: z.enum(TOOL_POLICY_MODES) }).strict()).min(1).max(500) }).strict(),
]);
type Row = typeof tables.mcpServer.$inferSelect;
type Replacement = Pick<Row, "headersCiphertext" | "oauthCiphertext">;
type Change = { replace: Replacement } | { disable: true } | { choices: ToolPolicyUpdate[]; external: boolean; reviewed: string[] };
const stale = () => json({ error: "service_changed" }, 409);
const target = (row: Row) => ({ organizationId: row.organizationId, source: "mcp" as const, targetId: row.id });

const reviewKey = (row: Row) => ({ keyPrefix: pluginToolReviewPrefix(row.organizationId), cacheKey: row.id });

// Policies omit tools left off. Only a complete list saved for this connection version can distinguish those from new names.
async function lastReview(row: Row) {
  const entry = await db.query.chatStateCache.findFirst({ where: reviewKey(row), columns: { value: true } });
  if (!entry) return;
  try {
    const saved = z.object({ version, names: z.array(z.string()) }).safeParse(JSON.parse(entry.value));
    if (saved.success && saved.data.version === row.updatedAt.getTime()) return new Set(saved.data.names);
  } catch { /* No reliable comparison. */ }
}

/** Network and object reads precede a short transaction. The same installation, account and settings must still be current. */
async function commit(userId: string, row: Row, change: Change) {
  const { organizationId, id } = row;
  if (!await activeMcpService(organizationId, row)) return false;
  const { mcpServer: server, member } = tables;
  const saved = await db.transaction(async tx => {
    const [admin] = await tx.select({ role: member.role }).from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId))).for("no key update");
    if (admin?.role !== "admin") return false;
    const where = and(eq(server.organizationId, organizationId), eq(server.id, id));
    const [current] = await tx.select().from(server).where(where).for("update");
    if (!current || current.pluginInstallationId !== row.pluginInstallationId || current.pluginServerName !== row.pluginServerName ||
        current.url !== row.url || current.updatedAt.getTime() !== row.updatedAt.getTime() ||
        current.oauthCiphertext !== row.oauthCiphertext || current.headersCiphertext !== row.headersCiphertext) return false;
    const policies = toolPolicyStore(target(row), tx);
    if ("choices" in change && current.enabled) {
      const keep = new Set(change.choices.filter(c => c.mode === "auto").map(c => c.actionId));
      if ([...await policies.list()].some(([action, mode]) => mode === "auto" && !keep.has(action))) {
        await stopServiceDocData(tx, { mcpServerId: id });
      }
    }
    if (!("disable" in change)) await policies.save(userId, "resetAll");
    const updatedAt = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1));
    if ("choices" in change) {
      await policies.save(userId, change.choices);
      const cache = tables.chatStateCache;
      const value = JSON.stringify({ version: updatedAt.getTime(), names: change.reviewed });
      await tx.insert(cache).values({ ...reviewKey(row), value, updatedAt }).onConflictDoUpdate({
        target: [cache.keyPrefix, cache.cacheKey], set: { value, updatedAt },
      });
    }
    await tx.update(server).set({
      ...("replace" in change ? change.replace : {}),
      enabled: "choices" in change, allowExternalChannels: "choices" in change && change.external,
      updatedAt,
    }).where(where);
    if (!("choices" in change)) await stopServiceDocData(tx, { mcpServerId: id }, "replace" in change);
    return true;
  });
  // A replacement or uninstall deletes its old row and policies. A pause leaves them inaccessible until resumed.
  return saved && await activeMcpService(organizationId, row);
}

async function catalog(row: Row, signal: AbortSignal) {
  const tools = await withMcpServer(row.organizationId, row, {
    source: "web", timeoutMs: 15_000, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  }, async (session, secrets) => {
    const listed = await session.listTools({ signal });
    return listed.flatMap(tool => {
      if (!integrationActionId.safeParse("mcp:" + row.id + ":" + tool.name).success ||
          redactDeep(tool.name, secrets) !== tool.name) return [];
      return [{ actionId: tool.name, impact: pluginToolImpact(tool.annotations), description: redactDeep(tool.description ?? "", secrets).slice(0, 300) }];
    });
  });
  if (new Set(tools.map(t => t.actionId)).size !== tools.length) throw new Error("Ambiguous service tools");
  const modes = await toolPolicyStore(target(row)).list();
  const externalOffered = await externalChannelsOffered(row.organizationId);
  const visible = tools.map(t => ({ ...t, mode: modes.get(t.actionId) ?? "off" }));
  const external = externalOffered && row.allowExternalChannels;
  const review = createHash("sha256").update(JSON.stringify([row.id, row.updatedAt, visible, externalOffered, external])).digest("hex");
  return { tools: visible, externalOffered, external, review };
}

/** Only a team admin can work on an active installation. The package never supplies registration data or headers. */
export async function managePluginService(actor: OrgActor, installationId: string, id: string, input: unknown, signal: AbortSignal) {
  const data = command.safeParse(input);
  if (!data.success) return json({ error: "invalid_input" }, 400);
  const request = data.data;
  const { organizationId, userId } = actor;
  const admin = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { role: true } });
  if (admin?.role !== "admin") return json({ error: "forbidden_role" }, 403);
  const row = await db.query.mcpServer.findFirst({ where: { organizationId, id, pluginInstallationId: installationId, ownerMemberId: { isNull: true } } });
  if (!row || !await activeMcpService(organizationId, row)) return json({ error: "not_found" }, 404);
  if ("version" in request && request.version !== row.updatedAt.getTime()) return stale();
  const metric = { userId, orgId: organizationId, source: actor.source };
  try {
    if (request.action === "disable") {
      return await commit(userId, row, { disable: true }) ? json({ ok: true }) : stale();
    }
    if (request.action === "oauth" || request.action === "key") {
      if (row.enabled && mcpReady(row)) return stale();
      captureProductEvent("waka_connection_started", metric, {
        kind: "connector", provider_class: "custom_mcp", method: request.action === "oauth" ? "oauth" : "headers", scope: "team", entry_point: "console",
      });
      if (request.action === "oauth") {
        const consent = await preparePluginConsent(actor, row, request.registration);
        const replace = { headersCiphertext: null, oauthCiphertext: sealMcpOAuth(consent.next) };
        if (!await commit(userId, row, { replace })) return stale();
        const response = json({ authorizationUrl: consent.authorizationUrl });
        response.headers.append("set-cookie", consent.cookie);
        return response;
      }
      const headers = authHeaders(request.header ? { type: "headers", headers: [{ name: request.header, value: request.value }] }
        : { type: "bearer", token: request.value });
      if (!headers) return json({ error: "invalid_input" }, 400);
      const replace = { headersCiphertext: sealMcpHeaders(headers), oauthCiphertext: null };
      // Do not discard a working account when a replacement credential is refused.
      await catalog({ ...row, ...replace }, signal);
      if (!await commit(userId, row, { replace })) return stale();
      captureConversion("waka_connector_connected", userId, undefined, {
        org_id: organizationId, connector: "custom_mcp", auth: "headers", scope: "team", reconnect: !!row.headersCiphertext,
      });
      return json({ ok: true });
    }
    if (!mcpReady(row) || (!row.oauthCiphertext && !row.headersCiphertext)) return json({ error: "sign_in_required" }, 409);
    const view = await catalog(row, signal);
    if (request.action === "review") {
      const saved = await lastReview(row);
      const tools = view.tools.map(tool => saved && !saved.has(tool.actionId) ? { ...tool, isNew: true } : tool);
      return await activeMcpService(organizationId, row) ? json({ ...view, tools }) : stale();
    }
    if (request.review !== view.review || (request.external && !view.externalOffered)) return stale();
    const ids = new Set(view.tools.map(t => t.actionId));
    if (!request.choices.some(c => c.mode !== "off") || request.choices.some(c => !ids.delete(c.actionId))) {
      return json({ error: "invalid_input" }, 400);
    }
    if (!await commit(userId, row, { ...request, reviewed: view.tools.map(t => t.actionId) })) return stale();
    captureProductEvent("waka_approval_policy_changed", metric, {
      channel: "web", scope: "team", mode: policyMetric(request.choices), entry_point: "tools",
    });
    if (request.external !== row.allowExternalChannels) captureProductEvent("waka_connection_scope_changed", metric, {
      kind: "custom_mcp", scope: "team", external_access: request.external,
    });
    return json({ ok: true });
  } catch (error) {
    // A remote error can include the request headers. Only expose categories.
    if (request.action === "key" || request.action === "oauth") captureProductEvent("waka_connection_failed", metric, {
      kind: "connector", provider_class: "custom_mcp", phase: request.action === "oauth" ? "start" : "submit", reason: "provider",
    });
    return json({ error: error instanceof McpOAuthError && error.code === "registration_unsupported" ? "registration_required" : "service_unavailable" }, 502);
  }
}
