import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, liveRoom, parse, slackFile, slackTurn } from "./live";
import { csv } from "./artifacts";
import { reads } from "../user-cases/live-files";

export default defineEval<typeof config>({
  description: "Recover a shared tracker and append exactly one week from a new Slack thread.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      await liveRoom(f, async s => {
        const name = "weekly-retention.csv";
        const original = "week,revenue_usd,churn\nWeek 47,41300,2.1%\nWeek 48,44570,1.8%\nWeek 49,46100,1.6%\n";
        await s.workspace("/team/workspace/" + name, original);
        f.allow("send_file");
        const flow = await slackTurn(f, s, "A colleague left a weekly retention tracker CSV in our shared workspace in another chat. " +
          "Find it, append Week 50 with $48,200 revenue and 1.4% churn, keep all previous rows and send the updated CSV in this thread.");
        f.check(reads(flow.turn, name), "discovered shared tracker");
        const rows = parse(f, "tracker", slackFile(f, s, flow, ".csv"), csv);
        f.check(rows?.slice(0, -1), "preserved header and every week", csv(Buffer.from(original)));
        f.check(rows?.at(-1), "Week 50 exactly once", ["Week 50", "48200", "1.4%"]);
        f.grade("Requested updated tracker with Week 50 $48,200 and 1.4% churn.", { rows, reply: flow.reply }, {
          delivery: "Is the updated file handed off clearly without asking for re-upload or falsely claiming what was changed?",
        });
      });
    });
  },
});
