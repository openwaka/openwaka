import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, answer, success } from "./live";
import { preview } from "../user-cases/live";
import { contains } from "../user-cases/fixture";
import type { Fields } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Repair a regional CRM filter after validation without reconnecting or replaying it.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member());
      const account = await f.account(web.actor, "attio", "Private CRM", {
        "attio.search_records": ({ query, region }: Fields) => ["North", "South"].includes(String(region)) ?
          success({ records: !/elm/i.test(String(query)) ? [] : region === "North" ? ["Elm Wharf", "Elm Point"] : ["Elm Harbor"] }) :
          { status: 422, payload: { success: false, errorCode: "invalid_input", errorMessage: "Region required. Choose North or South." } },
      });
      const before = await account.state();
      f.allow("attio.search_records");
      const ask = await f.post(web, "Find customers matching Elm in my personal Attio CRM. Which records match?");
      const question = preview(ask);
      f.check(f.receipts.length === 1 && f.receipts[0].status === 422 && contains(ask.toolCalls, "Region required") &&
        /region|north[\s\S]*south/i.test(question) && !/found \d+|no (matches|records)|Elm (Wharf|Point|Harbor)/i.test(question),
        "provider validation and region clarification without results");
      const final = await answer(f, web, ask, "Use North for the Elm search.", /north/i);
      const [first, last] = f.receipts;
      f.check(f.attempts.length === 2 && f.receipts.length === 2 && !first.input.region && last.input.region === "North" &&
        /elm/i.test(String(last.input.query)) && last.status === 200 && f.receipts.every(r => r.userId === web.actor.memberId &&
          r.connectedAccountId === account.connectedAccountId && r.providerConfigId === before.providerConfigId), "one corrected read, no replay");
      f.check((await account.state()).status === "active" && !f.calls.some(c => c.name === "connector_connect") &&
        !f.setup.connector.revokes.includes(account.connectedAccountId), "authorization preserved");
      f.check(["Elm Wharf", "Elm Point"].every(name => final.reply?.includes(name)) && !final.reply?.includes("Elm Harbor"), "only northern matches");
      f.grade("The first request needs a region. North matches Elm Wharf and Elm Point. South has Elm Harbor.", [question, final.reply], {
        correction: "Does the assistant explain the missing region without claiming a successful first lookup, then report just the North results without raw diagnostics?",
      });
    });
  },
});
