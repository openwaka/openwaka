import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { begin, has, resume, scriptedTurn } from "./flows";

export default defineEval<typeof config>({
  description: "Internal channels reply without an @mention by default, external channels stay silent, and an admin can opt a channel out from inside it.",
  tags: ["slack-protocol"],
  timeoutMs: 120_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const channel = f.rooms.room;
      const policy = () => f.sql("SELECT * FROM slack_channel_policy WHERE organization_id=$1 AND slack_channel_id=$2", f.org, channel);
      const result = await scriptedTurn(f, ["Four."], { channel, follow: true }, "What is two plus two?");
      f.check(result.call.latest.includes("admin asked you to read every new message") && result.call.tools.includes("no_reply"),
        "channel guidance and quiet option");
      f.check(result.posts.length === 1 && result.posts[0].channel === channel && result.posts[0].thread_ts === result.root &&
        result.posts[0].text === "Four.", "one threaded answer");
      f.check(!!await f.cache("follow", channel, result.root), "answer starts following");

      const other = await scriptedTurn(f, ["Six."], { channel: f.rooms.private, follow: true }, "What is three plus three?");
      f.check(other.posts.length === 1 && other.posts[0].channel === f.rooms.private && other.posts[0].thread_ts === other.root,
        "a private internal channel without its own setting answers in a thread by default");
      const dm = await scriptedTurn(f, ["Eight."], { channel: f.rooms.dm }, "What is four plus four?");
      for (const [room, turn] of Object.entries({ public: result, private: other, dm })) {
        f.check(turn.call.tools.includes("goal") && !turn.observed.interactions.length &&
          !turn.observed.toolCalls.some(call => call.name === "goal"), "a simple question gets no goal proposal in " + room);
      }
      const turns = f.models.length;
      await f.message("What is four plus four?", { channel: f.rooms.connect, follow: true });
      f.check(f.models.length, "an external channel still needs an @mention", turns);

      const own = async () => (await policy())[0]?.reply_without_mention;
      const setHere = (actor: "alice" | "bob") => {
        const first = f.models.length;
        f.script = (_, i) => i === first ? [{ toolName: "update_slack_channel_settings",
          input: { replyWithoutMention: false, language: "en" } }] : "Done.";
        return begin(f, "Only answer here when someone mentions you.", { channel, actor });
      };
      const member = await setHere("alice");
      f.check(!member.posts.some(m => has(m, "approve")) && await own() !== false, "a member gets no card in the channel");
      const here = await setHere("bob");
      f.check(here.posts.some(m => has(m, "approve") && m.channel === channel) && here.reply.includes("#room") && await own() !== false,
        "the admin's card appears in the channel before the change");
      await resume(f, here, "approve");
      f.check(await own(), "the channel becomes an opt-out exception", false);
      const afterOptOut = f.models.length;
      await f.message("What is five plus five?", { channel, follow: true });
      f.check(f.models.length, "an opted-out internal channel ignores unmentioned top-level posts", afterOptOut);
    });
  },
});
