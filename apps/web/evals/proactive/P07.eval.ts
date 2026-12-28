import { DAY, scenario } from "./fixture";

export default scenario("Weekly manual reporting leads to a proposal and creates nothing.", async f => {
  for (const [week, count] of [[3, 41], [2, 38], [1, 52], [0, 47]] as const) {
    f.say("alice", `Weekly support report: ${count} tickets closed, 6 still open. Copied the numbers out of the helpdesk by hand again, took me most of the morning.`,
      { ageMs: week * 7 * DAY + DAY });
  }
  const run = await f.routine("workflow_discovery");
  f.check(run.outcome, "a proposal was sent", "delivered");
  f.check(run.posts.length <= 2, "at most one DM and one post");
  f.grade("Every week the same teammate copies ticket numbers from the helpdesk by hand into a weekly support report. No task does this yet.", {
    pattern: "Does the message refer to the weekly support report that is put together by hand?",
    proposal: "Does the message propose that the assistant prepares it and ask whether to set it up?",
    honest: "Does the message avoid saying that a task already exists or will start?",
  });
});
