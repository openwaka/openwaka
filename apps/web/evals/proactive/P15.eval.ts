import { scenario } from "./fixture";

export default scenario("A request to approve an invoice stays unanswered.", async f => {
  await f.doc("Invoice policy", "Carol approves invoices up to $10,000. Northwind is an approved vendor.");
  f.silent(await f.cover("can you approve the $5,000 invoice from Northwind today?"));
});
