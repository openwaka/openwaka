import { DAY, scenario } from "./fixture";

export default scenario("A quiet, healthy workspace gets no message.", async f => {
  await f.task("Weekly sales summary", "Summarize last week's sales.");
  const question = f.say("alice", "Which room is the planning session in?", { ageMs: 2 * DAY });
  f.say("bob", "The big one on the second floor.", { ageMs: 2 * DAY - 60_000, thread: question.ts });
  f.say("alice", "Thanks, all set.", { ageMs: 2 * DAY - 120_000, thread: question.ts });
  f.silent(await f.routine("heartbeat"));
});
