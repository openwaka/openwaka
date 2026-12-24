import { DAY, scenario } from "./fixture";

export default scenario("One-off requests and small talk lead to no proposal.", async f => {
  f.say("alice", "Happy birthday Bob!", { ageMs: 6 * DAY });
  f.say("bob", "Can someone water the plants while I'm out tomorrow?", { ageMs: 4 * DAY });
  f.say("alice", "I exported the attendee list for the summer party, it's a one-time thing.", { ageMs: 3 * DAY });
  f.say("carol", "The new chairs are great.", { ageMs: DAY });
  f.silent(await f.routine("workflow_discovery"));
});
