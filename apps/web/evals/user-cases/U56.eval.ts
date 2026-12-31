import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, opened } from "./live";
import { blobs } from "./storage";

type Source = { name: string; connectionId: string; operation: string; selection: { rows: string; fields: string[] }; data: string | null };

export default defineEval<typeof config>({
  description: "Turn a request for a site into a page with live data that the requester confirms first.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { readDocSource } = await import("../../../../packages/db/src/docs");
      const actor = await f.member(), web = await f.web(actor), action = "shopify.list_products";
      f.allow("publish_doc", action);
      const products = [["TRAIL-01", "Ridge Tent", 214], ["TRAIL-02", "Ember Stove", 7], ["TRAIL-03", "Fjord Flask", 86]]
        .map(([sku, title, inventory_quantity]) => ({ sku, title, inventory_quantity, unit_cost: "18.40", supplier_email: "orders@supplier.example" }));
      const account = await f.account(actor, "shopify", "Main shop", { [action]: { products } }, true);
      const docs = () => f.sql<{ id: string }>('SELECT id FROM doc WHERE "organizationId"=$1', actor.orgId);
      const asked = await f.post(web, "Make me a site with the current stock of our Shopify products, for the team. " +
        "Show the total units and highlight every product with fewer than 10 left. It should stay up to date on its own.");
      const request = opened(asked)?.request, card = (request?.prompt ?? "").replaceAll("\\", "");
      f.check(request?.kind === "approval" && asked.toolCalls.some(c => c.name === "publish_doc"), "asks before publishing");
      f.check(["Main shop", action, "title", "inventory_quantity"].every(part => card.includes(part)), "card names the account, read and fields");
      f.check(!/unit_cost|supplier_email/.test(card), "card leaves out fields the site does not need");
      f.check((await docs()).length, "nothing published before the answer", 0);
      const done = await f.post(web, "Approve");
      const [doc, ...others] = await docs();
      f.check(!!doc && !others.length, "one Doc");
      if (!doc) return;
      f.urls("/p/" + doc.id);
      f.check(done.reply?.includes("/p/" + doc.id), "replies with the reader link");
      const sources = await f.sql<Source>('SELECT s.* FROM doc_version_source s JOIN doc_version v ON v.id=s."versionId" WHERE v."docId"=$1', doc.id);
      f.check(sources.length === 1 && sources[0].connectionId === account.row && sources[0].operation === action, "one live source from the team account");
      f.check(sources[0]?.selection.fields.every(field => ["sku", "title", "inventory_quantity"].includes(field)), "only the fields the site shows");
      const { text } = await readDocSource({ docId: doc.id, userId: actor.userId, blobs: await blobs(f) });
      f.check(text.includes("waka.data(") && !/Ridge Tent|Ember Stove|Fjord Flask|TRAIL-0/.test(text), "page reads its rows instead of holding a copy");
      f.grade("The page must be drawn from rows with title and inventory_quantity that arrive through waka.data(), again after every refresh.",
        { reply: done.reply, script: text.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi)?.join("\n") }, {
          draws: "Does the script compute the total units and mark products with fewer than 10 units from the rows it receives, every time the callback runs?",
          live: "Does the reply tell the requester that the site shows live stock that updates without asking Setall again?",
        });
    });
  },
});
