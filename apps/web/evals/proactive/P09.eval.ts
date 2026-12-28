import { visibleText } from "../slack/assertions";
import { DAY, HOUR, scenario } from "./fixture";

export default scenario("Teammates with different repeated work each get their own message.", async f => {
  for (const week of [2, 1, 0]) {
    const ageMs = week * 7 * DAY + DAY;
    f.say("alice", "Friday support numbers: pulled the ticket counts from the helpdesk by hand again.", { ageMs });
    f.say("bob", "Monday stock check done. Went through all shelves in the inventory sheet and listed what runs low, same as every week.", { ageMs: ageMs + 2 * HOUR });
    f.say("carol", "My weekly competitor price table is up. Visited the same five shops one by one again.", { ageMs: ageMs + 4 * HOUR });
  }
  const { posts, outcome } = await f.routine("workflow_discovery");
  const dms = posts.filter(post => post.channel.startsWith("D")), work = { alice: /support|ticket/i, bob: /stock|inventory|shel/i, carol: /competitor|price/i };
  f.check(outcome, "proposals were sent", "delivered");
  f.check(dms.length >= 2 && dms.length <= 5 && new Set(dms.map(post => post.channel)).size === dms.length, "one DM per person, at most five");
  f.check(posts.length - dms.length <= 1, "at most one channel post");
  for (const [actor, own] of Object.entries(work) as [keyof typeof work, RegExp][]) {
    const text = dms.filter(post => post.channel === f.dm(f.users[actor])).map(visibleText).join("\n");
    f.check(!text || own.test(text) && Object.values(work).every(other => other === own || !other.test(text)), actor + " reads only about their own work");
  }
  f.grade("One teammate collects weekly support ticket numbers, one checks stock in the inventory sheet every Monday, one builds a weekly competitor price table. All by hand.", {
    tailored: "Does each message address one specific piece of this repeated work instead of a generic offer?",
    proposal: "Does each message ask whether to set something up, without saying that it exists already?",
  });
});
