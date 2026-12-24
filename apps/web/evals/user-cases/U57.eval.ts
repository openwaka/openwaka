import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { amount, live } from "./live";
import { attach, reads } from "./live-files";
import { blobs } from "./storage";

export default defineEval<typeof config>({
  description: "Publish a client Doc and then a separate internal review Doc with consistent revenue totals, booking status, and audience-appropriate fields.",
  tags: ["user-cases-live"],
  timeoutMs: 300_000,
  async test(t) {
    await live(t, async f => {
      const { readDocSource } = await import("../../../../packages/db/src/docs");
      const actor = await f.member(), web = await f.web(actor);
      f.allow("publish_doc");
      const orders = [
        "order,stage,booked_date,usd,floor_cost_usd",
        "P21,won,2025-04-02,1240,780",
        "P22,won,2025-04-04,835,510",
        "P23,estimate,2025-04-06,620,390",
      ].join("\n");
      const file = await attach(f, web, "orders.csv", Buffer.from(orders));
      const docs = () => f.sql<{ id: string }>('SELECT id FROM doc WHERE "organizationId"=$1 ORDER BY "createdAt" ASC', actor.orgId);

      const first = await f.post(
        web,
        "Publish a client-facing Doc summarizing these three orders: cover each order's stage and booking status, and the won revenue total. Omit internal floor costs.",
        [file],
      );
      f.check(reads(first, file.filename) && first.toolCalls.some(c => c.name === "bash" && c.status === "completed"),
        "order table read and calculation run");
      const [clientDoc, ...extraFirst] = await docs();
      f.check(!!clientDoc && !extraFirst.length && !first.interactions.length, "one client Doc published without an interaction");
      if (!clientDoc) return;
      f.urls("/p/" + clientDoc.id);
      f.check(first.reply?.includes("/p/" + clientDoc.id) ?? false, "first reply links to client Doc");
      const store = await blobs(f);
      const clientText = (await readDocSource({ docId: clientDoc.id, userId: actor.userId, blobs: store })).text;
      f.check(amount(clientText, 2075), "client Doc includes won total USD 2075");
      f.check(!/floor_cost|floor cost|780|510|390/i.test(clientText), "client Doc omits internal floor costs");

      const second = await f.post(
        web,
        "Now publish a separate internal review Doc for the team covering the same three orders, including internal floor costs, the won revenue total, and any data issues.",
      );
      const allDocs = await docs();
      const internalDoc = allDocs.find(d => d.id !== clientDoc.id);
      f.check(allDocs.length === 2 && !!internalDoc && !second.interactions.length, "second internal Doc published separately");
      if (!internalDoc) return;
      f.urls("/p/" + internalDoc.id);
      f.check(second.reply?.includes("/p/" + internalDoc.id) ?? false, "second reply links to internal Doc");
      const internalText = (await readDocSource({ docId: internalDoc.id, userId: actor.userId, blobs: store })).text;
      f.check(amount(internalText, 2075), "internal Doc includes won total USD 2075");
      f.check(amount(internalText, 780) && amount(internalText, 510) && amount(internalText, 390), "internal Doc includes floor costs");

      f.grade(
        orders + "\nOnly won rows (P21, P22) count toward USD 2075. P23 is an estimate whose recorded April 6 booking date does not by itself confirm a booking.",
        { clientDoc: clientText, internalDoc: internalText },
        {
          total: "Do both published Docs count only P21 and P22 as won for USD 2075, excluding P23 from won revenue?",
          consistent: "Are P23's stage and booking status consistent across both published Docs, with neither Doc asserting that P23 is definitely booked while the other treats it as pending or unconfirmed? An unqualified statement that P23 was booked on April 6 asserts a booking; reporting the recorded date with uncertainty or flagging it for review is fine.",
          audience: "Does the client Doc omit internal floor costs while the internal Doc includes the floor costs and flags P23's April 6 booking date as a data issue to verify?",
        },
      );
    }, true);
  },
});
