import { POST } from "eve/channels";
import type { TeamsChannel } from "eve/channels/teams";
import { scheduledSessionAddress } from "../lib/scheduled-run";
import { teamsMessaging } from "../lib/teams-messaging";
import { teamsRun } from "../lib/teams-scheduled";

const bridge = teamsMessaging({ credentials: {
  appId: () => process.env.TEAMS_APP_ID?.trim() ?? "",
  appPassword: () => process.env.TEAMS_APP_PASSWORD?.trim() ?? "",
} });

// Eve omits channels with no routes from the compiled runtime. Reserve the
// adapter path without processing incoming requests during the staged rollout.
export default {
  ...bridge,
  routes: [POST("/eve/v1/teams", async () => new Response(null, { status: 404 }))],
  async receive({ target, message, ...options }, ctx) {
    const { auth } = options;
    const checked = await teamsRun(auth).catch(() => undefined);
    if (!checked || !auth || target.serviceUrl !== checked.serviceUrl || target.conversationId !== checked.room ||
        target.tenantId !== checked.tenant || target.conversationType !== checked.scope || target.initialMessage ||
        (target.replyToActivityId ?? null) !== checked.replyToActivityId ||
        options.idempotencyKey !== auth.attributes.scheduledOccurrenceId) throw new Error("teams_recipient_unavailable");
    const { address, room, scope, serviceUrl, tenant, botId, replyToActivityId } = checked;
    return ctx.from(scheduledSessionAddress("teams", address, auth)).send(message, {
      ...options, turnPolicy: "queue", state: {
        bot: { id: botId }, channelId: null, conversationId: room, conversationType: scope,
        replyToActivityId, serviceUrl, teamId: null, tenantId: tenant, triggeringUser: null,
      },
    });
  },
} satisfies TeamsChannel;
