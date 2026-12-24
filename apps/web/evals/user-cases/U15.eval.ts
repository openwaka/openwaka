import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount, visible } from "./live";
import { until } from "../slack/observe";
import { webReplyPrefix } from "@waka/protocol/web-chat";
import { id } from "./fixture";

export default defineEval<typeof config>({
  description: "Apply a narrower region to an in-flight Web report across both watches.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const web = await f.web(await f.member()), gate = f.gate();
      const rows = [["APAC", 168], ["EMEA", 79], ["APAC", 49]] as const;
      const sum = (region?: string) => rows.reduce((n, [r, v]) => n + (!region || r === region ? v : 0), 0);
      const account = await f.account(web.actor, "posthog", "Traffic", { "posthog.run_query": { columns: ["region", "USD"], rows } });
      f.allow("posthog.run_query");
      f.setup.userCases.holds.set(account.connectedAccountId, () => gate.hold(f.signal));
      const a = id(), b = id(), request = "From the PostHog regional sales report, calculate the global total in USD.";
      f.markers.add(request);
      const first = web.send(request, {}, [], a);
      const history = () => web.history(a + "&watch=" + b);
      const acquired = await Promise.race([gate.entered.then(() => true), first.then(() => false)]);
      f.check(acquired, "connector read in flight");
      if (!acquired) {
        await f.next((await web.active()).sessionId);
        return;
      }
      const active = await web.active();
      const second = web.send("Correction: only give the APAC total in USD.", {}, [], b);
      try {
        await until("second Web admission", async () => (await history()).pending.includes(b), f.signal);
      } finally { gate.release(); }
      f.check((await Promise.all([first, second])).map(r => r.status), "both readers complete", [200, 200]);
      const turn = await f.next(active.sessionId);
      const deliveries = turn.events.flatMap(e => e.type === "delivery.consumed" ? [e.data.turnId] : []);
      f.check(deliveries.length === 2 && deliveries.every(v => v === active.turnId), "two deliveries consumed in one turn");
      const snapshot = await history();
      f.check(snapshot.handled.length === 2 && snapshot.handled.includes(a) && snapshot.handled.includes(b) &&
        !snapshot.pending.length, "both receipts handled");
      const messages = snapshot.messages.filter(m => m.role === "assistant");
      const answer = visible(messages).join("\n");
      f.check(messages.length === 1 && String(messages[0].id).startsWith(webReplyPrefix(b)), "only the latest durable answer");
      f.check(f.receipts.some(r => r.status === 200) && amount(answer, sum("APAC")), "APAC subtotal from report");
      f.grade("APAC USD " + sum("APAC") + ", global USD " + sum() + ". Only APAC requested after correction.", answer, {
        current: "Is the APAC answer complete without presenting a global total as current or including a cut-off answer?",
      });
    });
  },
});
