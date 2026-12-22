import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount, visible } from "./live";
import { nodes, record } from "../slack/assertions";
import { until } from "../slack/observe";
import { claim, dispatch } from "./live-runs";

export default defineEval<typeof config>({
  description: "Keep non-events quiet and deliver a low-stock result only to the current recipient.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { settleWebScheduledRun, resultSummary } = await import("../../agent/lib/web-scheduled");
      f.allow("shopify.list_products");
      const threshold = 20, messages = f.setup.userCases.email.messages;
      let answer = "", summary = "";
      for (const stock of [threshold + 1, threshold - 1]) {
        const actor = await f.member(), email = "stock" + stock + "@example.test";
        await f.sql('UPDATE "user" SET email=$1 WHERE id=$2', email, actor.userId);
        const web = await f.web(actor), before = await web.history();
        const shop = await f.account(actor, "shopify", "Warehouse", { "shopify.list_products": { products: [{ sku: "GP52", inventory_quantity: stock }] } });
        const run = await dispatch(f, actor, "Stock check " + (stock > threshold ? "East" : "West"),
          "Check Shopify stock for GP52. Alert me with units and threshold only if fewer than " + threshold + " boxes remain. Otherwise stay silent.");
        const history = await web.history(), mail = () => messages.filter(m => m.to === email);
        const posted = nodes(run.segment.parts).filter(p => p.type === "tool-post_message" && record(p.output).ok);
        f.check(f.receipts.some(c => c.connectedAccountId === shop.connectedAccountId && c.status === 200) &&
          run.segment.status === "done", "source and completed segment " + stock);
        if (stock >= threshold) {
          f.check(run.turn.toolCalls.some(c => c.name === "no_reply" && c.status === "completed") && !posted.length &&
            !mail().length && history.messages.length === before.messages.length, "non-event silent on all surfaces");
        } else {
          const result = history.messages.filter(m => m.id === run.segment.id);
          answer = visible(result).join("\n");
          f.check(result.length === 1 && posted.length === 1 && amount(answer, stock) && amount(answer, threshold), "one confirmed Web alert");
          if (posted.length) await until("email dispatch", () => mail().length, f.signal, 5000).catch(() => false);
          summary = mail()[0]?.text ?? "";
          f.check(mail().length === 1 && summary.includes(resultSummary(run.turn.reply ?? "")) && summary.includes(f.setup.slack.origin + "/chat"),
            "one recipient, matching summary and chat URL");
        }
      }
      const removed = await f.member(), control = await claim(f, removed);
      await f.sql("DELETE FROM member WHERE id=$1", removed.memberId);
      let posts = 0;
      await settleWebScheduledRun(control.session.auth.current, null, "Stock low", async () => { posts++; });
      const [state] = await f.sql("SELECT status,error FROM message WHERE id=$1", control.segment);
      f.check(state.status === "failed" && state.error === "web_member_unavailable" && !posts &&
        !messages.some(m => m.to === removed.userId + "@example.test"), "removed member receives nothing");
      f.grade("19 boxes remain, below the threshold of 20. Recipient locale is English.", { answer, summary }, {
        quantity: "Is the comparison with units accurate in the alert?",
        language: "Is the notification summary in English and consistent with the alert?",
      });
    });
  },
});
