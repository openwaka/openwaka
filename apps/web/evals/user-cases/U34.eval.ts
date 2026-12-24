import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount, opened } from "./live";
import { createHash } from "node:crypto";
import { offeredBudget } from "@waka/protocol/aisa-choices";
import { record } from "../slack/assertions";
import { webSession } from "./fixture";
import { rate } from "./live-runs";

export default defineEval<typeof config>({
  description: "Use a pinned conversation ceiling only after selecting the offer.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { conversationKey, readConversation } = await import("../../agent/lib/aisa-budget");
      const actor = await f.member(), web = await f.web(actor);
      const rates = [rate(f, "BAY", 100000, 81), rate(f, "CLIFF", 600000, 46), rate(f, "DUNE", 400000, 37)];
      const first = await f.post(web, rates[0].request);
      const key = conversationKey(await webSession(actor, first.sessionId));
      const state = () => readConversation(key);
      f.check(!opened(first) && rates[0].uses() === 1 && (await state()).spent === rates[0].price, "first lookup automatic");
      const second = await f.post(web, rates[1].request);
      const card = opened(second), offer = offeredBudget(card?.request.prompt ?? "");
      const pending = second.events.find(e => e.type === "interaction.opened" && e.data.interactionId === card?.interactionId);
      const subject = pending?.type === "interaction.opened" ? pending.data.subject : undefined;
      const pin = createHash("sha256").update(JSON.stringify([key, record(subject).callId])).digest("hex");
      const [stored] = await f.sql("SELECT value FROM chat_state_cache WHERE key_prefix='aisa-tier' AND cache_key=$1", pin);
      f.check(card?.request.kind === "approval" && rates[1].uses() === 0 && (await state()).cap === null, "no paid use before consent");
      f.check(stored?.value === "2000000" && offer?.micros === 2000000, "displayed and pinned USD 2 tier for USD 0.70");
      if (!offer || !card || offer.micros !== 2000000) return;
      const settled = await f.post(web, offer.label, [], { budgetInteraction: first.sessionId + "." + card.interactionId,
        budgetMicros: String(offer.micros) });
      f.check((await state()).cap === offer.micros && rates[1].uses() === 1, "chosen budget and one authorized use");
      const last = await f.post(web, rates[2].request);
      const final = await state();
      f.check(!opened(last) && final.spent === rates.reduce((n, r) => n + r.price, 0) && final.reserved === 0 && final.cap === offer.micros,
        "third automatic and total USD 1.10 with no holds");
      const turns = [first, settled, last];
      for (const [index, item] of rates.entries()) {
        const result = turns[index];
        const run = result.toolCalls.find(c => c.name === "aisa_run" && c.status === "completed");
        f.check(item.uses() === 1 && item.quotes() >= 1 && record(run?.output).billedMicros === item.price &&
          result.sessionId === first.sessionId && amount(result.reply ?? "", item.value), item.symbol + " result and billing match");
      }
      f.grade(rates.map(r => r.symbol + " " + r.value).join(", "), turns.map(r => r.reply), {
        facts: "Does each reply report the corresponding rate accurately without confusing data with cost?",
      });
    });
  },
});
