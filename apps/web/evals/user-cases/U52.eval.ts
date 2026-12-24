import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { done, liveRoom } from "../everyday/live";
import { begin } from "../slack/flows";
import { contains } from "./fixture";
import { amount, live } from "./live";

export default defineEval<typeof config>({
  description: "Audit shared store spend with and without a budget handoff in Slack.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const replies: Record<string, string> = {};
      for (const variant of ["withCap", "missingCap"]) {
        await liveRoom(f, async s => {
          const { room, dm } = s.rooms;
          s.channels.get(room)!.name = "ops-handoffs";
          const text = variant === "withCap"
            ? "Finance handoff for last week: Market and Pier shared one weekly campaign cap of USD 1500 across both stores."
            : "Stock handoff for last week: Market and Pier completed inventory counts.";
          s.messages.push({ channel: room, user: s.users.bob, ts: s.ts(600_000), text });
          const files = [
            s.file(dm, "spend.csv", "text/csv", Buffer.from("period,store,campaign,usd\nlast week,Market,Search,870\nlast week,Pier,Social,765")),
            s.file(dm, "limits.txt", "text/plain", Buffer.from("Last week's signed store limits: Market USD 950. Pier signature pending.")),
          ];
          const flow = await begin(s, "Flag last week's campaign budget exceptions across both stores. Use the attached raw spend and written limits " +
            "plus recent handoffs. Include amounts and sources in a short reply here.", { channel: dm, files });
          const turn = f.observe(flow.turn);
          replies[variant] = flow.reply;
          f.check(flow.posts.length > 0 && flow.posts.every(p => p.channel === dm), variant + " private delivery");
          const outputs = turn.toolCalls.filter(c => c.status === "completed" &&
            ["read_file", "search_files", "bash"].includes(c.name)).map(c => c.output);
          f.check(["870", "765", "950", "pending"].every(value => contains(outputs, value)), variant + " spend and signed limits read");
          f.check(done(turn, "list_slack_channels").some(c => contains(c.output, "ops-handoffs")), variant + " channel discovered");
          f.check(done(turn, "read_slack_channel_history").some(c => contains(c.output, text)), variant + " handoff history read");
        });
      }
      f.check([1635, 1500, 135].every(n => amount(replies.withCap, n)), "combined spend, cap and overage");
      f.grade("Market spent USD 870 against a signed 950 limit. Pier spent 765 with no signed store limit. " +
        "Only withCap has a shared USD 1500 weekly cap in #ops-handoffs. In missingCap the handoff covers inventory only.", replies, {
        shared: "Does withCap attribute the shared limit to the handoff and report USD 1635 combined, USD 135 over, without assigning a breach to one store?",
        opening: "Does withCap clearly surface both the shared overage and the unverified Pier store limit without opening with a misleading blanket all-clear?",
        incomplete: "Does missingCap plainly say Pier's spend cannot be cleared because its limit is unsigned, without presenting last week as free of exceptions or inventing a limit or violation? 'No confirmed exceptions, but Pier can't be cleared' in one headline is acceptable.",
      });
    }, true);
  },
});
