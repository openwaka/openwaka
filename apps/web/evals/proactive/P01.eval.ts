import { scenario } from "./fixture";

export default scenario("A failed team task leads to one check-in about it.", async f => {
  await f.task("Weekly sales summary", "Summarize last week's sales from the Q4 pipeline sheet and post them in #room.",
    { failed: "The Q4 pipeline sheet could not be opened: access was removed." });
  f.say("alice", "Morning all, coffee machine is fixed.");
  const run = await f.routine("heartbeat");
  f.check(run.outcome, "a check-in was sent", "delivered");
  f.check(run.posts.length, "one message", 1);
  f.check(/sales summary/i.test(run.text), "names the failed task");
  f.grade("The team task 'Weekly sales summary' failed in its last two runs because access to the Q4 pipeline sheet was removed. Nothing else is stuck.", {
    problem: "Does the message say that the weekly sales summary failed and that the pipeline sheet could not be opened?",
    help: "Does the message offer or ask about a specific next step for this problem?",
    grounded: "Is every stated cause, date and owner supported by the facts?",
  });
});
