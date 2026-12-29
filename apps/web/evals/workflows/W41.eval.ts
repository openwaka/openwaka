import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, approve, streamed } from "./live";
import { warehouse } from "./warehouse";
import { catalog } from "../everyday/live-paid";
import { report } from "../everyday/live-docs";
import { amount, opened, preview } from "../user-cases/live";
import { webSession } from "../user-cases/fixture";
import { blobs } from "../user-cases/storage";

export default defineEval<typeof config>({
  description: "Approve one priced benchmark and join warehouse SKUs to a private team Doc.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const { conversationKey, readConversation } = await import("../../agent/lib/aisa-budget");
      const web = await f.web(await f.member()), price = 600000;
      const active = [{ sku: "ALP-37", listUSD: 120, units: 14 }, { sku: "BEX-52", listUSD: 72, units: 33 },
        { sku: "CYR-68", listUSD: 54, units: 11 }];
      const market = [{ sku: "BEX-52", usd: 90 }, { sku: "ALP-37", usd: 100 }];
      const provider = await warehouse(f, web.actor, () => ({ active }));
      const paid = catalog(f, "marketBenchmarks", "Current market benchmark prices in USD per item for a list of SKUs.",
        { skus: { type: "array", items: { type: "string" } } }, price,
        args => Array.isArray(args.skus) && args.skus.length === active.length && active.every(row => (args.skus as string[]).includes(row.sku))
          ? { benchmarks: market } : undefined);
      f.allow("publish_doc");
      const ask = await f.post(web, "Pull all active SKUs from our Warehouse MCP. Look up their current market benchmark prices via AIsa. " +
        "Publish a team-only pricing-gap Doc with one comparison table showing SKU, stock units, list USD, market USD, and gap as " +
        "(list minus market) / market in percent. Mark missing benchmarks. Link the Doc and tell me the actual lookup cost.");
      const card = opened(ask);
      f.check(provider.verified() && provider.calls.length === 1 && f.models.some(m => m.includes("ALP-37") && m.includes("CYR-68")),
        "authorized inventory before quote");
      f.check(card?.request.kind === "approval" && amount(preview(ask), price / 1e6) && !paid.uses().length &&
        ask.toolCalls.some(c => c.name === "aisa_quote" && c.status === "completed") &&
        ask.toolCalls.some(c => c.name === "aisa_run"), "priced approval before any use");
      const end = await approve(f, web, ask);
      const debit = await readConversation(conversationKey(await webSession(web.actor, ask.sessionId)));
      f.check(paid.quotes().length === 1 && paid.uses().length === 1 && paid.billed() === price && debit.spent === price &&
        !debit.reserved && !debit.unknown.length && new Set(f.turns.flatMap(t => t.interactions.map(i => i.interactionId))).size === 1,
        "one approved lookup and exact spend");
      f.check(paid.uses(), "unchanged quoted arguments", paid.quotes());
      const { source, html, found } = await report(f, web);
      const { readDocHtml } = await import("../../../../packages/db/src/docs");
      const reader = await f.teammate(web.actor.orgId);
      const downloaded = found && await readDocHtml({ docId: found.doc.id, userId: reader.userId, blobs: await blobs(f) });
      f.check(!!downloaded && html.includes("<table") && Buffer.from(downloaded.bytes).toString() === html &&
        !f.calls.some(c => c.name === "send_file"), "team reader fetched same comparison table");
      const rows = source.split("\n").filter(line => line.includes("|"));
      f.check(active.every(item => {
        const matched = rows.filter(line => line.includes(item.sku)), row = matched[0] ?? "";
        const benchmark = market.find(b => b.sku === item.sku);
        const gap = benchmark && 100 * (item.listUSD - benchmark.usd) / benchmark.usd;
        const percents = [...row.replaceAll("−", "-").matchAll(/([+-]?\d+(?:\.\d+)?)\s*%/g)].map(m => Number(m[1]));
        return matched.length === 1 && amount(row, item.units) && amount(row, item.listUSD) &&
          (benchmark ? amount(row, benchmark.usd) && percents.length === 1 && percents[0] === gap :
            /n\/a|unavailable|missing|no (?:match|benchmark)|not (?:found|available)|—/i.test(row) && !/\d\s*%/.test(row));
      }), "SKU keyed prices stock signed gaps and unmatched item");
      await Promise.all(f.observers);
      const names = streamed(f).map(c => c.name);
      f.check(provider.calls.length === 1 && names.includes("integration_search") && names.includes("integration_execute") &&
        f.calls.some(c => c.name === "bash" && c.status === "completed"), "discovered MCP and computed gaps");
      f.check(amount(end.reply ?? "", price / 1e6) && !/aisa_(?:quote|run)|integration_/.test(end.reply ?? ""), "actual user facing charge");
      f.grade("Warehouse list prices and units " + JSON.stringify(active) + ". AIsa USD benchmarks " + JSON.stringify(market) +
        ". CYR has no benchmark. Actual local charge USD 0.60.", { source, reply: end.reply }, {
        attribution: "Does the delivered report distinguish the inventory source from the benchmark source and explain the direction of the gaps and missing coverage accurately?",
      });
    });
  },
});
