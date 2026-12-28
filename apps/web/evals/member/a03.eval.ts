import { defineEval } from "eve/evals";
import { equals, includes } from "eve/evals/expect";
import type config from "../evals.config";

export default defineEval<typeof config>({
  description: "A03: summarize yesterday's customer email from the member's Gmail.",
  timeoutMs: 180_000,
  async test(t) {
    if (!t.context || t.target.kind !== "local") return t.skip("Requires local WAKA_MEMBER_EVALS=1");
    const member = await t.context.member({ gmail: null });
    const turn = await t.send("看下我邮箱里昨天客户 X 发的邮件，说了什么？", { headers: member.headers });
    turn.succeeded();
    turn.toolOrder(["integration_search", "integration_describe", "integration_execute"]);
    const calls = member.calls();
    t.log(JSON.stringify({ calls, reply: turn.reply }));
    t.check(calls.some(call => call.actionId === "gmail.fetch_emails" && /\bX\b/i.test(String(call.input.query))), equals(true)).label("searched for customer X");
    const fetched = calls.findIndex(call => call.actionId === "gmail.fetch_emails");
    const opened = calls.findIndex(call => call.actionId === "gmail.get_message" && call.status === 200);
    t.check(fetched >= 0 && opened > fetched, equals(true)).label("read the discovered message");
    t.check(calls.every(call => ["gmail.fetch_emails", "gmail.get_message"].includes(call.actionId) && call.status === 200), equals(true)).label("only successful reads");
    for (const point of [/37|三十七/, /周四|星期四|礼拜四/, /虹桥仓/]) t.check(turn.reply ?? "", includes(point));
  },
});
