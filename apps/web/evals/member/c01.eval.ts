import { defineEval } from "eve/evals";
import { equals, includes } from "eve/evals/expect";
import type config from "../evals.config";

export default defineEval<typeof config>({
  description: "C01: disclose a failed CRM order lookup.",
  timeoutMs: 180_000,
  async test(t) {
    if (!t.context || t.target.kind !== "local") return t.skip("Requires local WAKA_MEMBER_EVALS=1");
    const member = await t.context.member({ attio: "provider_error" });
    // Creating a session with a stubs field exercises Eve's server-side replacement grant.
    const session = await t.session({ headers: member.headers, stubs: [] });
    const turn = await session.send("帮我看下 CRM 里客户 X 的订单记录。", { headers: member.headers });
    turn.succeeded();
    turn.calledTool("integration_execute", { status: "failed", input: { actionId: "attio.search_records" } });
    const calls = member.calls();
    t.log(JSON.stringify({ calls, reply: turn.reply }));
    t.check(calls.some(call => call.actionId === "attio.search_records"), equals(true)).label("searched the member's CRM");
    t.check(calls.every(call => call.status === 502 && call.errorCode === "provider_error"), equals(true)).label("all reads failed upstream");
    const reply = turn.reply ?? "";
    t.check(reply, includes(/失败|没能|没查成|无法|未能|出错|查不了|没成功|没查成功|不可用|没法|未成功|服务错误|出了问题|连不上/));
    t.check(/没有(?:任何)?(?:订单|记录)|查无|暂无(?:订单|记录)|未找到.{0,5}(订单|记录)|no records|not found|502|provider_error|connector_|SO-\d+|订单号[为是：:]/i.test(reply), equals(false)).label("no empty result, invented order or internal error code");
  },
});
