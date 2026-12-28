import { db, ownApis, type ToolPolicyUpdate } from "@waka/db";
import { defineTool, type ToolContext } from "eve/tools";
import { policyMetric } from "../../lib/api/connector-tools";
import { saveServiceTools, serviceTools, validChanges } from "../../lib/api/service-tools";
import { changeMethods, methodPermission, methodTools } from "../../lib/api/custom-api-permissions";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { chatAudience, verifiedInteractiveChat } from "../lib/chat-audience";
import { permissionPrompt } from "../lib/connector-approval-copy";
import { memberLocale } from "../lib/connector-sign-in";
import { agentActor, agentDimensions } from "../lib/product-events";
import { reviewedApproval, claimReview } from "../lib/reviewed-change";
import { aisaApiConfigFromEnv } from "../lib/aisa-api";
import { SETTINGS_LABELS } from "../lib/settings-approval-copy";
import { manageInput, notConfigured } from "./routing";

type Actor = { organizationId: string; userId: string };
type Dimensions = ReturnType<typeof agentDimensions>;

async function apiTools({ organizationId, targetId }: { organizationId: string; targetId: string }) {
  const api = await db.query.customApi.findFirst({ where: { ...ownApis, id: targetId, organizationId } });
  if (!api) return null;
  const tools = await methodTools(api), revision = api.updatedAt.getTime();
  const overrides = new Map(tools.flatMap(tool => tool.overrideMode ? [[tool.actionId, tool.overrideMode] as const] : []));
  return {
    account: { source: "custom_api" as const, targetId, label: api.name, scope: "team" as const, status: api.enabled ? "active" : "disabled" },
    allowExternalChannels: api.allowExternalChannels, tools, overrides, revision,
    async save(actor: Actor, updates: ToolPolicyUpdate[], dimensions: Dimensions) {
      const saved = await changeMethods({ ...actor, source: "agent" }, targetId, { updates: updates.map(update => methodPermission.parse(update)) }, dimensions,
        { revision, from: updates.map(({ actionId }) => overrides.get(actionId) ?? null) });
      return "ok" in saved;
    },
  };
}

export function servicePermissions(env: NodeJS.ProcessEnv) {
  async function plan(raw: unknown, { session, abortSignal }: Pick<ToolContext, "session" | "abortSignal">) {
    const input = manageInput.parse(raw);
    const { source, targetId } = input;
    if (!source || source === "oomol" || !targetId || input.scope === "personal") throw new Error("Select a team account by source and targetId.");
    if ((source === "ads" || source === "social") && !aisaApiConfigFromEnv(env)) throw new Error(notConfigured);
    const room = await chatAudience(session.auth);
    const actor = await verifiedInteractiveChat(session, session.turn?.id, async () => room);
    if (!actor || session.parent || room.personalAccountsOnly || session.auth.current?.attributes.webAudience || session.auth.current?.authenticator === "waka-teams") throw new Error("Use a verified internal chat.");
    const { organizationId, userId } = actor;
    const member = await db.query.member.findFirst({ where: { id: actor.id, organizationId, userId }, columns: { role: true } });
    const canManage = member?.role === "admin";
    const state = source === "custom_api" ? await apiTools({ organizationId, targetId })
      : await serviceTools({ organizationId, source, targetId }, abortSignal, env);
    if (!state) throw new Error("Select one of this team's accounts.");
    const { tools, overrides, account } = state;
    const unreachable = "probeError" in state && !!state.probeError;
    if (input.action === "list_permissions") {
      const q = input.query?.toLowerCase();
      return { listing: { account, canManage, ...(unreachable && { note: "The server did not answer, so only the tools that someone set are listed." }), tools: tools.filter(t => !q || [t.name, t.description, t.actionId].some(v => v.toLowerCase().includes(q))) } };
    }
    if (!canManage || input.action !== "update_permissions") throw new Error("Only a team admin can update permissions.");
    if (!!input.changes === !!input.resetAll) throw new Error("Specify changes or resetAll.");
    const prefix = source === "mcp" ? `mcp:${targetId}:` : source === "custom_api" ? `api:${targetId}:` : source + ":";
    const updates = input.changes?.map(({ actionId, mode }) => ({
      actionId: actionId.startsWith(prefix) ? actionId.slice(prefix.length) : actionId, mode: mode === "default" ? null : mode,
    })) ?? [...overrides.keys()].sort().map(actionId => ({ actionId, mode: null }));
    if (unreachable && updates.some(({ mode }) => mode)) throw new Error("The MCP server did not answer, so its tools cannot be checked. Try again, or ask a team admin to check it in Integrations.");
    if (!updates.length || !validChanges(tools, updates)) throw new Error("Select distinct tools from this account.");
    const changes = updates.map(({ actionId, mode }) => ({ actionId, from: overrides.get(actionId) ?? null, to: mode }));
    // The status only says whether the account answered just now.
    const pin = JSON.stringify([{ ...account, ...(source === "mcp" && { status: null }), ...("revision" in state && { revision: state.revision }) }, changes, !!input.resetAll]);
    const locale = input.language ?? await memberLocale(userId);
    const external = "allowExternalChannels" in state && state.allowExternalChannels && updates.some(({ mode }) => mode !== "off");
    const prompt = permissionPrompt({ service: source, account: account.label + " (" + targetId + ")", scope: "team" },
      changes, locale, session.auth.current!.authenticator, external ? SETTINGS_LABELS[locale].externalWarning : undefined);
    const caller = session.auth.current;
    return { actor, pin, prompt, updates, async save(key: string) {
      if ("save" in state) return state.save({ organizationId, userId }, updates, agentDimensions(caller));
      if (!await saveServiceTools({ organizationId, source: state.account.source, targetId }, userId, updates, overrides)) return false;
      captureProductEvent("waka_approval_policy_changed", agentActor(caller, key), {
        ...agentDimensions(caller), scope: "team", mode: policyMetric(updates), entry_point: "chat",
      });
      return true;
    } };
  }
  return defineTool({
    description: "Account permissions", inputSchema: manageInput,
    approval: reviewedApproval("service-permissions-target", async (raw, ctx) => {
      const result = await plan(raw, ctx);
      return result.listing ? null : result;
    }),
    async execute(input, ctx) {
      const result = await plan(input, ctx);
      if (result.listing) return result.listing;
      const { actor, updates, save, pin } = result;
      if (!ctx.approval) throw new Error("Approval required.");
      const verify = await claimReview("service-permissions-target", actor, ctx);
      verify(pin);
      if (!await save(JSON.stringify([ctx.session.id, ctx.callId]))) throw new Error("Permissions changed. Request fresh approval.");
      return { ok: true, updates };
    },
  });
}
