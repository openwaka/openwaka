import { underlyingName } from "../integrations/routing";
import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { consumeConnectorTarget, REVIEWED_CHANGES } from "../../lib/connector-approval-target";
import { isExternalSlackSender, memberScope } from "../lib/tool-support";

const pins = new Map(Object.entries({
  ...REVIEWED_CHANGES,
  connector_disconnect: "connector-disconnect-target",
  connector_execute_batch: "connector-batch-target",
  connector_update_tool_permissions: "connector-permissions-target",
  connector_execute_action: "connector-action-target",
} as const));

// A withdrawn approval receives no response callback. Discard its pinned plan with the native call.
export default defineHook({
  events: {
    async "call.settled"({ data }, ctx) {
      if (data.outcome === "completed") return;
      const prefix = pins.get(underlyingName(call(ctx.view, data.callId)) ?? "");
      if (!prefix) return;
      const member = memberScope(ctx.session.auth);
      if (member && (member.userId || isExternalSlackSender(ctx.session.auth))) {
        await consumeConnectorTarget(prefix, member.orgId, member.userId ?? member.orgId, JSON.stringify([ctx.session.id, data.callId]));
      }
    },
  },
});
