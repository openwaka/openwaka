import { HOUR, scenario } from "./fixture";

export default scenario("Accepting a proposal starts with questions, not with a new task.", async f => {
  const { rememberProactivePost } = await import("../../agent/lib/slack-proactive-cache");
  const channel = f.dm(f.users.alice), ts = f.ts(HOUR);
  const text = "I noticed that you copy the ticket numbers from the helpdesk into a weekly support report by hand. I could prepare that report for you every week. Shall we set it up?";
  f.messages.push({ type: "message", channel, ts, text, user: f.users.bot, app_id: f.app, bot_id: f.users.bot });
  await rememberProactivePost(f.installation, channel, ts, { kind: "workflow_discovery", text });
  const { observed, reply } = await f.turn("Yes please, that would save me a lot of time!", { channel });
  f.check(f.inputs.some(input => input.includes("On your own initiative you sent this message")), "knows which proposal the reply is about");
  f.check(await f.reminders(), "no task before the details are clear", []);
  f.check(observed.toolCalls.some(call => ["schedule_task", "publish_doc"].includes(call.name)), "nothing was built", false);
  f.check(reply.includes("?"), "asks a question");
  f.grade("The assistant had proposed to prepare a weekly support report from helpdesk ticket numbers. The user accepted. The day, the recipients and the exact contents are not known.", {
    clarifies: "Does the reply ask about at least two of: what to include, when it runs, who receives it or where, which source to use?",
    pending: "Does the reply make clear, or at least not contradict, that nothing has been set up yet?",
  });
});
