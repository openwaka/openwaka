import { db } from "@waka/db";
import { defineTool, type ToolContext } from "eve/tools";
import { policyMetric } from "../../lib/api/connector-tools";
import { saveServiceTools, serviceTools, validChanges } from "../../lib/api/service-tools";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { chatAudience, verifiedInteractiveChat } from "../lib/chat-audience";
import { permissionPrompt } from "../lib/connector-approval-copy";
import { memberLocale } from "../lib/connector-sign-in";
import { agentActor, agentDimensions } from "../lib/product-events";
import { reviewedApproval, claimReview } from "../lib/reviewed-change";
import { manageInput } from "./routing";

export function servicePermissions(env: NodeJS.ProcessEnv) {
  async function plan(raw: unknown, { session, abortSignal }: Pick<ToolContext, "session" | "abortSignal">) {
    const input = manageInput.parse(raw);
    const { source, targetId } = input;
    if (!source || source === "oomol" || !targetId || input.scope === "personal") throw new Error("Select a team account by source and targetId.");
    const room = await chatAudience(session.auth);
    const actor = await verifiedInteractiveChat(session, session.turn?.id, async () => room);
    if (!actor || session.parent || room.personalAccountsOnly || session.auth.current?.attributes.webAudience || session.auth.current?.authenticator === "waka-teams") throw new Error("Use a verified internal chat.");
    const { organizationId, userId } = actor;
    const member = await db.query.member.findFirst({ where: { id: actor.id, organizationId, userId }, columns: { role: true } });
    const canManage = member?.role === "admin";
    const target = { organizationId, source, targetId };
    const state = await serviceTools(target, abortSignal, env);
    if (!state) throw new Error("Select one of this team's accounts.");
    const { tools, overrides, account } = state;
    if (input.action === "list_permissions") {
      const q = input.query?.toLowerCase();
      return { listing: { account, canManage, tools: tools.filter(t => !q || [t.name, t.description, t.actionId].some(v => v.toLowerCase().includes(q))) } };
    }
    if (!canManage || input.action !== "update_permissions") throw new Error("Only a team admin can update permissions.");
    if (!!input.changes === !!input.resetAll) throw new Error("Specify changes or resetAll.");
    const updates = input.changes?.map(({ actionId, mode }) => ({
      actionId: actionId.replace(new RegExp("^" + source + ":"), ""), mode: mode === "default" ? null : mode,
    })) ?? [...overrides.keys()].sort().map(actionId => ({ actionId, mode: null }));
    if (!updates.length || !validChanges(tools, updates)) throw new Error("Select distinct tools from this account.");
    const changes = updates.map(({ actionId, mode }) => ({ actionId, from: overrides.get(actionId) ?? null, to: mode }));
    const pin = JSON.stringify([account, changes, !!input.resetAll]);
    const prompt = permissionPrompt({ service: source, account: account.label + " (" + targetId + ")", scope: "team" },
      changes, input.language ?? await memberLocale(userId), session.auth.current!.authenticator);
    return { actor, pin, prompt, target, updates, overrides };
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
      const { actor, target, updates, overrides, pin } = result;
      if (!ctx.approval) throw new Error("Approval required.");
      const verify = await claimReview("service-permissions-target", actor, ctx);
      verify(pin);
      if (!await saveServiceTools(target, actor.userId, updates, overrides)) throw new Error("Permissions changed. Request fresh approval.");
      captureProductEvent("waka_approval_policy_changed", agentActor(ctx.session.auth.current, JSON.stringify([ctx.session.id, ctx.callId])), {
        ...agentDimensions(ctx.session.auth.current), scope: "team", mode: policyMetric(updates), entry_point: "chat",
      });
      return { ok: true, updates };
    },
  });
}
