import { underlyingName } from "../integrations/routing";
import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { consumeConnectorTarget } from "../../lib/connector-approval-target";
import { memberScope } from "../lib/tool-support";

const PINS = { ads_execute: "ads-execute-target", ads_disconnect: "ads-disconnect-target" } as const;

// A withdrawn or denied approval receives no execute call. Discard the change it pinned with the native call.
export default defineHook({
  events: {
    async "call.settled"({ data }, ctx) {
      if (data.outcome === "completed") return;
      const name = underlyingName(call(ctx.view, data.callId));
      if (name !== "ads_execute" && name !== "ads_disconnect") return;
      const member = memberScope(ctx.session.auth);
      if (member?.userId) {
        await consumeConnectorTarget(PINS[name], member.orgId, member.userId, JSON.stringify([ctx.session.id, data.callId]));
      }
    },
  },
});
