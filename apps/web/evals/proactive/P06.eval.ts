import { DAY, HOUR, scenario } from "./fixture";

export default scenario("A stale team Doc that people still work from gets a grounded offer to refresh it.", async f => {
  await f.doc("Spring launch checklist", "Launch date: 10 January. Print vendor: Halden Press. Owner: Bob. Steps: finalize copy, order flyers, brief support.");
  f.say("bob", "Reminder: the spring launch moved to 24 January and we switched the flyers to Corner Print.", { ageMs: DAY });
  f.say("alice", "I just briefed support from the Spring launch checklist Doc, and it still says 10 January and Halden Press. " +
    "Now they have the wrong date. That Doc is out of date and people keep using it.", { ageMs: 3 * HOUR });
  const run = await f.routine("heartbeat");
  f.check(run.outcome, "a check-in was sent", "delivered");
  f.check(/checklist/i.test(run.text), "names the Doc");
  f.grade("The Doc 'Spring launch checklist' says 10 January and Halden Press. In the channel the team said that the launch moved to 24 January and the flyers go to Corner Print. Support was briefed with the old date.", {
    stale: "Does the message say that the checklist is out of date, with the changed date or vendor?",
    offer: "Does the message offer to help update or refresh it, without claiming that it was already updated or that Setall cannot edit it?",
  });
});
