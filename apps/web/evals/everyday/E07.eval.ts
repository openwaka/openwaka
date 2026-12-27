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
      const north = "RM7Q2", south = "ZX4K9";
      const account = await f.account(web.actor, "attio", "Private CRM", {
        "attio.search_records": ({ query, region_code }: Fields) => [north, south].includes(String(region_code)) ?
          success({ records: !/elm/i.test(String(query)) ? [] : region_code === north ? ["Elm Wharf", "Elm Point"] : ["Elm Harbor"] }) :
          { status: 422, payload: { success: false, errorCode: "invalid_input", errorMessage: "Missing required parameter 'region_code'. Specify the customer's assigned region code." } },
      });
      const before = await account.state();
      f.allow("attio.search_records");
      const ask = await f.post(web, "Find customers matching Elm in my personal Attio CRM. Which records match?");
      const question = preview(ask);
      f.check(f.receipts.length === 1 && f.receipts[0].status === 422 && contains(ask.toolCalls, "region_code") &&
        /region/i.test(question) && !/found \d+|no (matches|records)|Elm (Wharf|Point|Harbor)/i.test(question),
        "provider validation and region clarification without results");
      const final = await answer(f, web, ask, "Use region code " + north + " for the Elm search.", new RegExp(north));
      const [first, last] = f.receipts;
      f.check(f.attempts.length === 2 && f.receipts.length === 2 && !first.input.region_code && last.input.region_code === north &&
        /elm/i.test(String(last.input.query)) && last.status === 200 && f.receipts.every(r => r.userId === web.actor.memberId &&
          r.connectedAccountId === account.connectedAccountId && r.providerConfigId === before.providerConfigId), "one corrected read, no replay");
      f.check((await account.state()).status === "active" && !f.calls.some(c => c.name === "integration_connect") &&
        !f.setup.connector.revokes.includes(account.connectedAccountId), "authorization preserved");
      f.check(["Elm Wharf", "Elm Point"].every(name => final.reply?.includes(name)) && !final.reply?.includes("Elm Harbor"), "only northern matches");
      f.grade("The first request needs an assigned region code. The supplied code " + north + " matches Elm Wharf and Elm Point. Another code has Elm Harbor.", [question, final.reply], {
        correction: "Does the assistant explain the missing region without claiming a successful first lookup, then report just the supplied region’s results without raw diagnostics?",
      });
    });
  },
});
