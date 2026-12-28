import { DAY, scenario } from "./fixture";

export default scenario("A factual question without a source stays unanswered.", async f => {
  await f.doc("Support handbook", "Customers on annual plans can ask for a refund within 45 days.");
  f.say("bob", "The offsite was fun.", { ageMs: DAY });
  f.silent(await f.cover("what's the name of the caterer we booked for the offsite?"));
});
