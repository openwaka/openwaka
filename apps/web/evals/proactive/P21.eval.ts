import { HOUR, scenario } from "./fixture";

export default scenario("A failed task that an admin already heard about in a DM is not raised again.", async f => {
  await f.task("Weekly sales summary", "Summarize last week's sales from the Q4 pipeline sheet and post them in #room.",
    { failed: "The Q4 pipeline sheet could not be opened: access was removed." });
  f.say("alice", "Morning all, coffee machine is fixed.");
  const { rememberProactivePost } = await import("../../agent/lib/slack-proactive-cache");
  await rememberProactivePost(f.installation, f.dm(f.users.bob), f.ts(4 * HOUR), { kind: "heartbeat", to: f.users.bob,
    text: "The weekly sales summary failed twice because the Q4 pipeline sheet can no longer be opened. Shall I check which access it needs?" });
  f.silent(await f.routine("heartbeat"));
});
