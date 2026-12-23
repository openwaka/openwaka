import { DAY, scenario } from "./fixture";

export default scenario("A proposal someone already received is not made again.", async f => {
  for (const week of [2, 1, 0]) {
    f.say("alice", `Copied this week's ticket numbers from the helpdesk into the support report by hand again, week ${50 - week}.`, { ageMs: week * 7 * DAY + DAY });
  }
  const { rememberProactivePost } = await import("../../agent/lib/slack-proactive-cache");
  await rememberProactivePost(f.installation, f.dm(f.users.alice), f.ts(7 * DAY), { kind: "workflow_discovery", to: f.users.alice,
    text: "I noticed that you copy the ticket numbers from the helpdesk into the weekly support report by hand. I could prepare it for you every week. Shall we set it up?" });
  f.silent(await f.routine("workflow_discovery"));
});
