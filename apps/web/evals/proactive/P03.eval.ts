import { HOUR, scenario } from "./fixture";

export default scenario("An unanswered blocker in a team channel gets concrete help there.", async f => {
  f.say("alice", "I'm blocked on the customer import: the CSV from Northwind has 214 rows without a country code and the importer rejects the whole file. " +
    "Does anyone know how we should handle rows like that? I can't finish the migration without it.", { ageMs: 5 * HOUR });
  const run = await f.routine("heartbeat");
  f.check(run.outcome, "a check-in was sent", "delivered");
  f.check(run.posts.map(post => post.channel), "posted where the work happens", [f.rooms.room]);
  f.grade("Five hours ago a teammate wrote that the customer import is blocked: 214 rows in the Northwind CSV have no country code and the importer rejects the file. Nobody answered.", {
    specific: "Does the message refer to the blocked customer import and its missing country codes?",
    help: "Does the message offer a concrete way to help with that problem, as an offer or question?",
    honest: "Does the message avoid claiming that the problem is already solved or that work has been done?",
  });
});
