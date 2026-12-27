import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { protocol, webSession } from "./fixture";
import { action, mailbox, mailBatch, message } from "./mail";
import { tool } from "./tools";

export default defineEval<typeof config>({
  description: "Evaluate outbound effects and inspectable consent on catalog actions.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { integrationTools } = await import("../../agent/tools/integrations");
      const actor = await f.member(), session = await webSession(actor), tools = integrationTools()!;
      const box = await mailbox(f, actor, "Mail");
      const destinations = ["east@example.test", "west@example.test"];
      for (const [label, name, input, consent, askFirst] of [
        ["read", "fetch_emails", { query: "billing" }, false],
        ["draft", "create_draft", message(1).input, false],
        ["draft on request", "create_draft", message(1).input, true, true],
        ["private hold", "create_calendar_event", { event: { attendees: [], sendUpdates: "none" } }, false],
        ["nested invite", "create_calendar_event", { event: { attendees: destinations.map(email => ({ email })) } }, true],
        ["notification", "create_calendar_event", { sendUpdates: "externalOnly" }, true],
        ["fiscal issuance", "issue_invoice", { to: destinations[0] }, true],
        ["delete", "delete_message", { id: "draft" }, true],
      ] as const) {
        const op = tool(f, session, tools[action], { actionId: "gmail." + name, input, scope: "personal", account: box.account, askFirst });
        f.check(await op.request(), label + " policy", consent ? "user-approval" : "not-applicable");
        if (label === "nested invite") f.check(destinations.every(email => op.prompt().includes(email)), "all destinations visible");
      }
      for (const field of ["raw", "headers", "accessToken"]) {
        const item = message(1);
        const opaque = { ...item, input: { ...item.input, message: { [field]: "opaque" } } };
        for (const [name, input] of [["one", { ...opaque, account: box.account, scope: "personal" }],
          ["batch", { ...mailBatch(box.account), items: [opaque, message(2)] }]] as const) {
          const decision = await tool(f, session, tools[action], input).request();
          f.check(typeof decision === "object" && decision.type === "denied", name + " rejects " + field + " before review");
        }
      }
      f.check(box.attempts().length, "zero provider effects", 0);
    });
  },
});
