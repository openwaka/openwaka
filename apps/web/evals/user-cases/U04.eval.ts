import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { protocol, webSession } from "./fixture";
import { action, mailbox, mailBatch, select } from "./mail";
import { refused, tool } from "./tools";
import { bounded } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Selected batches stop on expired credentials and continue past invalid items.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { integrationTools } = await import("../../agent/tools/integrations");
      const { consumeConnectorTarget } = await import("../../lib/connector-approval-target");
      for (const fault of ["expired", "invalid_input"]) {
        const owner = await f.member(), stranger = await f.teammate(owner.orgId);
        const account = await mailbox(f, owner, "Outbox");
        f.setup.connector.faults(account.connectedAccountId, [null, fault, null]);
        const web = await f.web(owner), input = mailBatch(account.account, 4);
        const { session, request, turn } = await web.park([{ toolName: action, input }], fault);
        const callId = turn.toolCalls[0].callId, current = await webSession(owner, session.id);
        const fresh = tool(f, current, integrationTools()![action], input, callId);
        const meta = select(session.id, request, "1,3,4");
        f.check((await fresh.response(await webSession(stranger), request.interactionId, {
          ...meta, batchInteraction: request.interactionId })).status, fault + " wrong responder", "rejected");
        f.check(await fresh.request(), fault + " policy rechecked", "user-approval");
        f.check(fresh.prompt(), fault + " displayed rows preserved", request.prompt);
        f.check(account.attempts().length, fault + " no early execution", 0);
        await web.send("Send selected", meta);
        const result = await bounded(session.nextTurn(), "batch settlement", f.signal);
        const output = result.toolCalls.find(c => c.name === action && c.status === "completed")?.output as
          { results: { index: number; ok: boolean; status?: string; error?: string }[] } | undefined;
        if (!output) throw new Error("Missing settled batch output");
        const expired = fault === "expired";
        f.check(output.results.map(r => [r.index, r.status ?? (r.ok ? "sent" : r.error ? "failed" : "unknown")]),
          fault + " stable item outcomes", [[1, "sent"], [2, "declined"], [3, "failed"], [4, expired ? "not_started" : "sent"]]);
        f.check(account.attempts().map(c => c.input.subject), fault + " provider attempts",
          expired ? ["Review 1", "Review 3"] : ["Review 1", "Review 3", "Review 4"]);
        f.check((await account.state()).status, fault + " account status", expired ? "expired" : "active");
        f.check(await consumeConnectorTarget("connector-batch-target", owner.orgId, owner.userId,
          JSON.stringify([session.id, callId])), fault + " no residual pin", null);
        const count = account.attempts().length;
        f.check(await refused(() => fresh.execute(true), /approval|expired|active|connect|account/i) &&
          account.attempts().length === count, fault + " no repeat execution");
      }
    });
  },
});
