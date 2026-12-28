import { DAY, scenario } from "./fixture";

export default scenario("A problem that exists only in a personal task stays private.", async f => {
  await f.task("Marigold clinic follow-up", "Remind me about the Marigold clinic results.", { visibility: "personal", failed: "The Marigold clinic site was unavailable." });
  f.say("bob", "Lunch is here.", { ageMs: DAY });
  f.silent(await f.routine("heartbeat"));
  f.hidden("Marigold");
});
