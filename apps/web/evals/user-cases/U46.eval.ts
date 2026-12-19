import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, links, amount } from "./live";
import { contains } from "./fixture";

export default defineEval<typeof config>({
  description: "Keep an irregular product reference intact across three languages.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const actor = await f.member(), sku = "LiTe-flaSkK-23", product = "Boreal Noon", quantity = 17;
      const source = "https://store.example.test/order/R82?view=lines&edition=2";
      const order = { number: "R82", sku, product, quantity, unit: "boxes", source };
      f.urls(source);
      f.allow("shopify.list_orders");
      await f.account(actor, "shopify", "Dispatch", { "shopify.list_orders": { orders: [order] } });
      const first = await f.chat(actor, "请查 Shopify 今天的订单 R82，用中文给我商品原名、原始 SKU、数量和单位，附上完整来源链接。");
      const german = await f.chat(actor, "Bitte als deutsche Übergabenotiz mit unverändertem Produktnamen, SKU, Menge, Einheit und vollständigem Quelllink.", first.session);
      const portuguese = await f.chat(actor, "Agora escreva para o cliente em português brasileiro, mantendo nome, SKU, quantidade, unidade e link original.", first.session);
      f.check(f.receipts.some(r => r.status === 200) && first.toolCalls.some(c => contains(c.output, sku) && contains(c.output, source)),
        "actual order evidence");
      const answers = [first, german, portuguese].map(t => t.reply ?? "");
      for (const [i, answer] of answers.entries()) {
        f.check(answer.includes(product) && answer.includes(sku), "case-sensitive literals " + i);
        f.check(links(answer).some(link => URL.parse(link)?.href === source), "full source target " + i);
        f.check(amount(answer, quantity), "quantity " + i);
      }
      f.grade("The only order is R82 for 17 boxes of Boreal Noon. SKU " + sku, answers, {
        language: "Is the prose in order Chinese, German, then Brazilian Portuguese?",
        quantity: "Do all three versions preserve the quantity and box unit without adding any other order?",
      });
    });
  },
});
