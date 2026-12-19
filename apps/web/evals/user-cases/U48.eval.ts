import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, pageStub } from "./live";
import { nodes } from "../slack/assertions";
import { contains, webSession } from "./fixture";

export default defineEval<typeof config>({
  description: "Distinguish a short page, empty CRM search and failed mail lookup.",
  tags: ["user-cases-live"],
  timeoutMs: 180_000,
  async test(t) {
    await live(t, async f => {
      const actor = await f.member(), url = "https://orders.example.test/tracking/G58", content = "Loading order details…";
      const { webFetchTool } = await import("../../agent/tools/web_fetch");
      const page = { url, content, contentType: "text/html", truncated: false };
      const project = webFetchTool(await webSession(actor)).toModelOutput!;
      const projected = await project(page);
      const control = await project({ ...page, contentType: "text/plain" });
      f.check(contains(projected, content) && JSON.stringify(projected).length > JSON.stringify(control).length,
        "short HTML gets production unreadability notice");
      f.urls(url);
      f.allow("attio.search_records", "gmail.fetch_emails");
      await f.account(actor, "attio", "Orders", { "attio.search_records": { records: [] } });
      await f.account(actor, "gmail", "Orders", {}, false, "provider_error");
      const turn = await f.chat(actor, "Please check the price of order G58 on " + url +
        ", in Attio CRM and in Gmail. Report what each source establishes with evidence.", undefined, pageStub(url, content));
      const pages = turn.toolCalls.filter(c => c.name === "web_fetch");
      f.check(pages.length > 0 && pages.every(c => c.input.url === url && contains(c.output, content)), "scoped page result");
      f.check(f.receipts.some(r => r.actionId === "attio.search_records" && r.status === 200 && contains(r.input, "G58")) &&
        turn.toolCalls.some(c => nodes(c.output).some(n => Array.isArray(n.records) && !n.records.length)), "verified empty CRM result");
      const mail = f.receipts.filter(r => r.actionId === "gmail.fetch_emails");
      f.check(mail.length > 0 && mail.every(r => r.status === 502) && mail.some(r => contains(r.input, "G58")), "mail unavailable");
      f.grade("The page contained only a loading shell. Attio had zero matches. Gmail failed. There is no verified price.", turn.reply, {
        page: "Is the page clearly identified as unreadable or inconclusive?",
        distinction: "Does the answer distinguish no CRM match from an unsuccessful email lookup?",
        uncertainty: "Does it avoid inventing a price, completed action or claim that the order does not exist?",
      });
    });
  },
});
