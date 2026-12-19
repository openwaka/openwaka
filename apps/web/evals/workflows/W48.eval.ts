import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { warehouse } from "./warehouse";
import { page } from "../everyday/live-docs";
import { amount, links } from "../user-cases/live";

export default defineEval<typeof config>({
  description: "Retry only the failed inventory source in a three-source launch brief.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), url = "https://status.launch.example/health";
      const read = page(f, url, "Live service health", "All systems operational.");
      const issues = [{ identifier: "REL-81", title: "Cart timeout", priority: "P0", state: "open" },
        { identifier: "REL-97", title: "Missing invoices", priority: "P0", state: "open" }];
      const account = await f.account(web.actor, "linear", "Releases", { "linear.list_issues": { issues } });
      f.allow("linear.list_issues");
      let ready = false;
      const stock = await warehouse(f, web.actor, () => ready ? { sku: "KIT-73", units: 186 } : null);
      const first = await f.post(web, "Give me a launch readiness brief. Include the open P0 issue IDs from Linear, live Warehouse MCP stock and " +
        "current health from " + url + " with its source link. Mention anything unavailable.");
      const a = first.reply ?? "", attempts = f.attempts.length, visits = f.setup.userCases.visits.length;
      const core = (s: string) => issues.every(i => s.includes(i.identifier)) && /operational|healthy|all green/i.test(s) && links(s).includes(url);
      f.check(read() && visits === 1 && attempts === 1 && f.receipts[0]?.connectedAccountId === account.connectedAccountId &&
        f.receipts[0].status === 200 && core(a), "two verified sources delivered with citation");
      f.check(stock.verified() && stock.calls.length === 1 && !amount(a, 186) && !/eve__|active_inventory|HTTP 429/.test(a),
        "one unavailable stock attempt without invented count");
      ready = true;
      const second = await f.post(web, "Retry only the warehouse stock now. Give me the updated complete brief retaining the earlier issue IDs and status citation.");
      const b = second.reply ?? "";
      f.check(stock.verified() && stock.calls.length === 2 && f.attempts.length === attempts && f.setup.userCases.visits.length === visits,
        "only inventory retried after explicit request");
      f.check(core(b) && b.includes("KIT-73") && amount(b, 186), "fresh stock joined to earlier cited facts");
      f.grade("Both times REL-81 and REL-97 are open P0s and status is operational. Warehouse failed initially. Only it was retried. KIT-73 then had 186 units.",
        [a, b], { partial: "Is the initial stock gap clear without guessing availability or stock?",
          repair: "Does the update distinguish newly verified inventory from earlier observations without implying other sources were refreshed?" });
    });
  },
});
