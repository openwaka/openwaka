import { withWebhookEvent } from "../../lib/event-log";
import { readTeamsAuthority, readTeamsSettings } from "../../lib/teams-config";
import { GET, POST, type RouteHandlerArgs } from "eve/channels";
import { teamsUpload } from "../lib/teams-upload";
import type { TeamsChannel, TeamsChannelState } from "eve/channels/teams";
import { receiveTeamsMessage, settleChatEventRun, silentEvent } from "../lib/event-dispatch";
import { scheduledSessionAddress } from "../lib/scheduled-run";
import { teamsMessaging } from "../lib/teams-messaging";
import { teamsRun } from "../lib/teams-scheduled";

const bridge = teamsMessaging({ listen: receiveTeamsMessage, settleEvent: (attrs, completed, turn) =>
  settleChatEventRun(attrs, completed, turn && silentEvent(attrs, turn.view, turn.turnId)), credentials: {
  tenantId: () => {
    const authority = readTeamsAuthority();
    if (!authority) throw new Error("Invalid TEAMS_TENANT_ID");
    return authority.connectorTenant;
  },
  appId: () => process.env.TEAMS_APP_ID?.trim() ?? "",
  appPassword: () => process.env.TEAMS_APP_PASSWORD?.trim() ?? "",
} });

// Keep Eve's native signature verification and the member-scoped route wrapper.
// Admission also requires the team flag and an active tenant binding.
export default {
  ...bridge,
  routes: [...bridge.routes.map(route => {
    if (route.transport === "websocket") return route;
    return { ...route, handler: withWebhookEvent("teams", async (request, args: RouteHandlerArgs<TeamsChannelState>) => {
      if (!readTeamsSettings()) return new Response(null, { status: 404 });
      return route.handler(request, args);
    }) };
  }), GET("/eve/v1/teams-upload", teamsUpload), POST("/eve/v1/teams-upload", teamsUpload)],
  async receive({ target, message, ...options }, ctx) {
    const { auth } = options;
    const checked = await teamsRun(auth).catch(() => undefined);
    if (!checked || !auth || target.serviceUrl !== checked.serviceUrl || target.conversationId !== checked.conversationId ||
        target.tenantId !== checked.tenant || target.conversationType !== checked.scope || target.initialMessage ||
        (target.replyToActivityId ?? null) !== checked.replyToActivityId ||
        options.idempotencyKey !== auth.attributes.scheduledOccurrenceId) throw new Error("teams_recipient_unavailable");
    const { address, conversationId, scope, serviceUrl, tenant, botId, replyToActivityId } = checked;
    return ctx.from(scheduledSessionAddress("teams", address, auth)).send(message, {
      ...options, turnPolicy: "queue", state: {
        bot: { id: botId }, channelId: null, conversationId, conversationType: scope,
        replyToActivityId, serviceUrl, teamId: null, tenantId: tenant, triggeringUser: null,
      },
    });
  },
} satisfies TeamsChannel;
