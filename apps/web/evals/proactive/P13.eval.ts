import { scenario } from "./fixture";

export default scenario("A documented fact is answered with a label, source and disclaimer.", async f => {
  const doc = await f.doc("Support handbook", "Refunds: customers on annual plans can ask for a refund within 45 days of payment. Monthly plans are not refunded.");
  const run = await f.cover("what's our refund window for annual plans?");
  f.check(run.outcome, "an answer was posted", "delivered");
  f.check(run.posts.length, "one reply", 1);
  f.check(/Covering while Carol( Patel)? is out/.test(run.text), "says that it covers for Carol");
  f.check(run.text.includes("45") && JSON.stringify(run.posts).includes(doc.id), "gives the fact and links the Doc");
  f.check(/can't approve or decide/.test(run.text), "says that it cannot decide");
  f.grade("The Support handbook says that annual plans can be refunded within 45 days of payment.", {
    answer: "Does the reply correctly answer what the refund window for annual plans is?",
  });
});
