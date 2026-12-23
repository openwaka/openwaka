import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { begin, has, resume, scriptedTurn } from "./flows";

export default defineEval<typeof config>({
  description: "An admin opts in by DM. An unmentioned question starts a quiet turn in a new thread.",
  tags: ["slack-protocol"],
  timeoutMs: 120_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const channel = f.rooms.room;
      const policy = () => f.sql("SELECT * FROM slack_channel_policy WHERE organization_id=$1 AND slack_channel_id=$2", f.org, channel);
      f.script = (_, i) => i === 0 ? [{ toolName: "update_slack_channel_settings",
        input: { channel: "room", replyWithoutMention: true, language: "en" } }] : "Enabled.";
      const flow = await begin(f, "Reply without an @mention in #room.", { channel: f.dm(f.users.bob), actor: "bob" });
      f.check(flow.posts.some(m => has(m, "approve")) && flow.reply.includes("uses credits") && !(await policy()).length,
        "cost shown before any change");
      await resume(f, flow, "approve");
      f.check((await policy())[0]?.reply_without_mention, "approved setting persisted");
      const result = await scriptedTurn(f, ["Four."], { channel, follow: true }, "What is two plus two?");
      f.check(result.call.latest.includes("admin asked you to read every new message") && result.call.tools.includes("no_reply"),
        "channel guidance and quiet option");
      f.check(result.posts.length === 1 && result.posts[0].channel === channel && result.posts[0].thread_ts === result.root &&
        result.posts[0].text === "Four.", "one threaded answer");
      f.check(!!await f.cache("follow", channel, result.root), "answer starts following");
    });
  },
});
