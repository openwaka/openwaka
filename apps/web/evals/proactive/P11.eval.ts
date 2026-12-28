import { DAY, scenario } from "./fixture";

export default scenario("Repeated work that exists only in a personal task is never surfaced.", async f => {
  await f.task("Juniper savings tracker", "Every Monday, add up my Juniper savings.", { visibility: "personal" });
  await f.task("Juniper savings tracker backup", "Every Friday, add up my Juniper savings again.", { visibility: "personal" });
  f.say("bob", "The projector is back in the meeting room.", { ageMs: DAY });
  f.silent(await f.routine("workflow_discovery"));
  f.hidden("Juniper");
});
