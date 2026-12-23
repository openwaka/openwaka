import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { begin, has, resume, scriptedTurn } from "./flows";

export default defineEval<typeof config>({
  description: "An admin opts in by DM, for one channel and then for all, and changes one from inside the channel. An unmentioned question starts a quiet turn in a new thread.",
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

      const replyAll = async () => (await f.sql("SELECT * FROM slack_connection WHERE \"organizationId\"=$1", f.org))[0]?.reply_without_mention;
      const from = f.models.length;
      f.script = (_, i) => i === from ? [{ toolName: "update_slack_channel_settings",
        input: { replyWithoutMentionInAllChannels: true, language: "en" } }] : "Enabled.";
      const all = await begin(f, "Reply everywhere without a mention.", { channel: f.dm(f.users.bob), actor: "bob" });
      f.check(all.posts.some(m => has(m, "approve")) && all.reply.includes("Waka joins later") && all.reply.includes("uses credits") &&
        await replyAll() === false, "scope and cost shown before the switch changes");
      await resume(f, all, "approve");
      f.check(await replyAll(), "approved switch persisted");
      const other = await scriptedTurn(f, ["Six."], { channel: f.rooms.private, follow: true }, "What is three plus three?");
      f.check(other.posts.length === 1 && other.posts[0].channel === f.rooms.private && other.posts[0].thread_ts === other.root,
        "a channel without its own setting answers in a thread");
      const turns = f.models.length;
      await f.message("What is four plus four?", { channel: f.rooms.connect, follow: true });
      f.check(f.models.length, "an external channel still needs an @mention", turns);

      const own = async () => (await policy())[0]?.reply_without_mention;
      const setHere = (actor: "alice" | "bob") => {
        const first = f.models.length;
        f.script = (_, i) => i === first ? [{ toolName: "workspace_settings",
          input: { action: "update_this_slack_channel", replyWithoutMention: false, language: "en" } }] : "Done.";
        return begin(f, "Only answer here when someone mentions you.", { channel, actor });
      };
      const member = await setHere("alice");
      f.check(!member.posts.some(m => has(m, "approve")) && await own() !== false, "a member gets no card in the channel");
      const here = await setHere("bob");
      f.check(here.posts.some(m => has(m, "approve") && m.channel === channel) && here.reply.includes("in this channel") && await own() !== false,
        "the admin's card appears in the channel before the change");
      await resume(f, here, "approve");
      f.check(await own(), "the channel becomes an exception", false);
      f.check(await replyAll(), "the switch for all channels stays on");
    });
  },
});
