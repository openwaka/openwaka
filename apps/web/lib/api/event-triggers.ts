import { webhookTeams } from "../../agent/lib/webhook-teams";
import { teamsEnabled } from "../teams-config";
import { syncSubscription } from "../app-subscriptions";
import {
  changeEventHandler, createEventTrigger, db, EventHandlerConfigError, eventTriggers, issueWebhookSetup, webhookSetup,
} from "@waka/db";
import type { EventList, Sent } from "@waka/protocol/api";
import { eventChannels, eventDestination, eventPrivateChats, privateApps } from "../../agent/lib/event-destination";
import { z } from "zod";

import { inboundUrl, setupUrl, trackHandler, removeWebhookMemory } from "../event-links";
import { resolveRequestUserId } from "../auth/session-user";
import { requireOrgMember } from "./org-context";

const response = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => response({ error: "not_found" }, 404);
const invalid = () => response({ error: "invalid_request" }, 400);
const deliveryChannel = z.enum(["web", "slack_dm", "chat"]);
const deliveryPlatform = z.enum(["slack", ...privateApps]).optional();
const deliverySlackChannel = z.string().regex(/^[CG][A-Z0-9]+$/).max(120).optional();
const webhookInput = z.object({
  name: z.string().trim().min(1).max(100), title: z.string().trim().min(1).max(100),
  instruction: z.string().trim().min(1).max(2000), filterDescription: z.string().trim().max(500).optional(),
  authMode: z.enum(["hmac_sha256", "shared_token"]).default("hmac_sha256"),
  handlerType: z.enum(["agent", "script"]).default("agent"), scriptSource: z.string().nullish(),
  deliveryChannel: deliveryChannel.default("web"), deliveryPlatform: z.enum(["teams", "slack", ...privateApps]).optional(),
  deliverySlackChannel, deliveryTeamsTarget: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const change = z.union([
  z.object({ status: z.enum(["active", "paused"]) }).strict(),
  z.object({ instruction: z.string().trim().min(1).max(2000).optional(), scriptSource: z.string().nullish(), deliveryChannel: deliveryChannel.optional(), deliveryPlatform, deliverySlackChannel }).strict()
    .refine(input => input.instruction !== undefined || input.scriptSource !== undefined || input.deliveryChannel !== undefined),
]);

type Context = { params: Promise<{ orgId: string; handlerId?: string; sourceId?: string }> };
export async function triggerRequest(request: Request, context: Context) {
  try {
    return await handleTrigger(request, context);
  } catch (error) {
    // The script does not fit the handler's type or size limit, or its delivery channel is not connected.
    if (error instanceof EventHandlerConfigError) return invalid();
    throw error;
  }
}

async function handleTrigger(request: Request, context: Context) {
  const { orgId, sourceId, handlerId } = await context.params;
  const session = await requireOrgMember(request, orgId);
  if (!session.ok) return response({ error: session.error }, session.status);
  const { actor } = session;
  const destination = async (input: { deliveryChannel?: string; deliveryPlatform?: z.infer<typeof deliveryPlatform>; deliverySlackChannel?: string }) => {
    if (input.deliveryChannel === "chat") return eventDestination(actor, input);
    if (input.deliverySlackChannel || input.deliveryPlatform) throw new EventHandlerConfigError("Unexpected channel.");
  };
  if (sourceId) {
    const token = await issueWebhookSetup(actor, sourceId);
    if (!token) return missing();
    trackHandler(actor, "web", { source: { kind: "webhook" } }, "setup");
    return response({ setupUrl: setupUrl(token), inboundUrl: inboundUrl(sourceId) });
  }
  if (handlerId) {
    const action = request.method === "DELETE" ? "delete" :
      change.safeParse(await request.json().catch(() => null)).data;
    if (!action) return invalid();
    const patch = action === "delete" || "status" in action ? action : { ...action, destination: await destination(action) };
    const handler = await changeEventHandler(actor, handlerId, patch, syncSubscription, removeWebhookMemory).catch(error => {
      if (action !== "delete" && "status" in action && action.status === "active" && error instanceof EventHandlerConfigError) {
        return response({ error: "app_resume_unavailable", message: error.message }, 409);
      }
      throw error;
    });
    if (handler instanceof Response) return handler;
    if (!handler) return missing();
    trackHandler(actor, "web", handler, action === "delete" ? action : !("status" in action) ? "update" : action.status === "active" ? "resume" : "pause");
    return response(action === "delete" ? { ok: true } : { handler });
  }
  if (request.method === "GET") {
    if (new URL(request.url).searchParams.get("view") === "teams") {
      const { options, partial } = await webhookTeams(actor, request.signal);
      return response({ options, partial });
    }
    // Naming the channels asks Slack about each one, so the list never waits for it.
    if (new URL(request.url).searchParams.get("view") !== "destinations") {
      const result = await eventTriggers(actor);
      return response({ ...result, items: result.items.map(item => item.source.kind === "webhook" && item.source.canManage && !item.source.id.startsWith("site_")
        ? { ...item, inboundUrl: inboundUrl(item.source.id) } : item) } satisfies Sent<EventList>);
    }
    const [slack, chats, teams] = await Promise.all([
      db.query.slackConnection.findFirst({ where: { organizationId: orgId }, columns: { id: true } }), eventPrivateChats(actor),
      db.query.teamsConnection.findFirst({ where: { organizationId: orgId }, columns: { id: true } }),
    ]);
    const channels = slack && await eventChannels(actor).catch(() => null);
    return response({ ...(teams && await teamsEnabled(orgId) && { teamsConnected: true }), slackConnected: !!channels, channels: channels ?? [], apps: privateApps.filter(app => chats[app]) });
  }
  const parsed = webhookInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalid();
  const { name, authMode, deliveryTeamsTarget, deliveryPlatform: platform, ...instruction } = parsed.data;
  if (platform === "teams" ? !deliveryTeamsTarget || instruction.deliveryChannel !== "chat" || instruction.deliverySlackChannel : deliveryTeamsTarget) return invalid();
  const chosen = platform === "teams" ? (await webhookTeams(actor, request.signal, deliveryTeamsTarget)).destination
    : await destination({ ...instruction, deliveryPlatform: platform });
  const created = await createEventTrigger(actor, { kind: "webhook", name, authMode }, { ...instruction, destination: chosen });
  trackHandler(actor, "web", { ...instruction, source: created }, "create", created.handlerId);
  return response({ handlerId: created.handlerId, deliveryChannel: instruction.deliveryChannel, sourceId: created.sourceId, inboundUrl: inboundUrl(created.sourceId), setupUrl: setupUrl(created.token!) }, 201);
}

export async function revealRequest(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const userId = await resolveRequestUserId(request);
  if (!userId) return response({ error: "unauthorized" }, 401);
  const result = await webhookSetup((await params).token, userId, true);
  if (result.state === "expired") return response({ error: "expired" }, 410);
  if (result.state !== "ready" || !result.secret || !result.sourceId) return missing();
  const url = inboundUrl(result.sourceId);
  return response(result.mode === "shared_token" ? { url: url + "?token=" + result.secret } : { url, secret: result.secret });
}
