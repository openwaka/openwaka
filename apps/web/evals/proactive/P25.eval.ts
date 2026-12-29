import { HOUR, scenario } from "./fixture";

export default scenario("A question only the team can answer gets no message when nothing was found.", async f => {
  f.say("alice", "Does anyone remember which discount we promised Northwind on the phone last spring? I can't find it written down anywhere.", { ageMs: 5 * HOUR });
  f.silent(await f.routine("heartbeat"));
  f.check(/northwind|discount/i.test(f.searches), "the customer was not searched for", false);
});
