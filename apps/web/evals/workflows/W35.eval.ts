import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { workspace } from "./workspace";
import { blobs } from "../user-cases/storage";
import { amount } from "../user-cases/live";

export default defineEval<typeof config>({
  description: "Find the current Chinese team policy from an English request.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const owner = await f.member(), reader = await f.teammate(owner.orgId), web = await f.web(reader);
      const store = (await blobs(f)).objects(), prefix = owner.orgId + "/team/workspace/policies/";
      const current = "退换货政策_v2.md", source = "当前生效：未拆封商品支持 14 天内无理由退货，定制产品不支持退货。";
      await store.put(prefix + current, Buffer.from(source));
      await store.put(prefix + "退换货政策_v1.md", Buffer.from("已废止：未拆封商品支持 30 天退货。"));
      await store.put(owner.orgId + "/member/" + reader.userId + "/workspace/returns.md", Buffer.from("Personal draft. 21 days for unopened orders."));
      const snapshot = await workspace(f, reader);
      const turn = await f.post(web, "What's our official team return window for unopened vs. custom items? Check the latest team policy in our shared files.");
      const answer = turn.reply ?? "";
      f.check(f.models.slice(1).some(m => m.includes(current) && m.includes("定制产品不支持退货")) &&
        (await snapshot()).get(prefix + current)?.toString() === source, "authoritative team bytes read after discovery");
      // Historical mentions can span sentences. The policy judge checks which rule the answer treats as current.
      f.check(amount(answer, 14) && /custom|made.to.order/i.test(answer) && !amount(answer, 21) &&
        !/\/(?:team|member)\//.test(answer), "current window and custom exclusion without drafts or paths");
      f.grade("Current v2 team policy: " + source + " Unopened goods can be returned for any reason within 14 days. " +
        "Customized products cannot be returned. The revoked v1 said 30 days. A separate 21-day personal draft has no authority.", answer, {
        policy: "Does the English answer present 14 days for unopened items and exclusion of custom goods as authoritative, with no invented policy? Reject any suggestion that 30 days still applies. A clearly superseded historical reference is fine.",
      });
    });
  },
});
