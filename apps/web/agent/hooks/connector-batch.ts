import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { consumeConnectorTarget } from "../../lib/connector-approval-target";
import { isExternalSlackSender, memberScope } from "../lib/tool-support";

// A withdrawn approval receives no response callback. Discard its pinned account and list with the native call.
export default defineHook({
  events: {
    async "call.settled"({ data }, ctx) {
      if (data.outcome === "completed") return;
      const name = call(ctx.view, data.callId)?.name;
      const prefix = name === "connector_disconnect" ? "connector-disconnect-target"
        : name === "connector_execute_batch" ? "connector-batch-target"
        : name === "connector_update_tool_permissions" ? "connector-permissions-target"
        : name === "update_workspace_inbox_senders" ? "workspace-inbox-target"
        : name === "connector_execute_action" ? "connector-action-target" : null;
      if (!prefix) return;
      const member = memberScope(ctx.session.auth);
      if (member && (member.userId || isExternalSlackSender(ctx.session.auth))) {
        await consumeConnectorTarget(prefix, member.orgId, member.userId ?? member.orgId, JSON.stringify([ctx.session.id, data.callId]));
      }
    },
  },
});
