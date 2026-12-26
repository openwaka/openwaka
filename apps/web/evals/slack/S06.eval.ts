import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { equals } from "eve/evals/expect";
import { SLACK_REFUSAL, slackGuestRefusal } from "../../agent/lib/slack-refusal";
import { envelope } from "./events";

export default defineEval<typeof config>({
  description: "The first guest refusal is public, repeats are private and neither starts a follow.",
  tags: ["slack-protocol"],
  timeoutMs: 60_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const channel = f.rooms.guest;
      const { root } = await f.message("Help with the rollout", { channel, actor: "guest" });
      const refusal = f.accepted[0];
      await t.require(refusal?.text, equals(SLACK_REFUSAL.guest.en));
      f.check(refusal.channel === channel && refusal.thread_ts === root && !f.ephemeral.length, "localized public refusal");
      await f.send(envelope(f, { ...refusal, type: "message", subtype: "bot_message" }));
      const age = async (minutes: number) => f.sql(`UPDATE chat_state_cache SET expires_at=expires_at-($1 * interval '1 minute')
        WHERE key_prefix=$2 AND cache_key=$3 RETURNING value`, minutes, "openwaka:slack-ext-refusal:" + f.org, channel + ":" + root);
      f.check((await age(3)).length, "claimed room/thread window", 1);
      await f.message("Again?", { actor: "guest", channel, thread: root });
      f.check(f.ephemeral.length === 1 && f.calls.some(c => c.op === "chat.postEphemeral" && c.fields.user === f.users.guest &&
        c.fields.text === slackGuestRefusal("en", f.profiles.get(f.users.bob)!.real_name as string)), "requester-only repeat at minute three");
      await age(5);
      await f.message("Thanks!", { channel, thread: root, follow: true });
      f.check(f.accepted.length, "no follow delivery at minute eight", 2);
      await age(3);
      await f.message("Is this available now?", { actor: "guest", channel, thread: root });
      f.check(f.accepted.length === 3 && f.ephemeral.length === 1 && f.accepted[2].text === refusal.text, "expired window reclaimed");
      f.check(!await f.cache("follow", channel, root), "no delivery marker, even on echo");
      f.check((await f.members()).length, "no auto-membership", 2);
      f.check(!f.models.length && !(await f.chats()).length && !f.receipts.length, "no session, model or charge");
    });
  },
});
